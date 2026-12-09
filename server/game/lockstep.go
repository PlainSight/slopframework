package game

import (
	"encoding/base64"
	"time"

	"github.com/plainsight/slopframework/server/wire"
)

// LockstepConfig configures a command-relay lockstep session.
//
// The server never runs the simulation: it only clocks turns, stamps each
// client command with the next turn it finalises and relays every turn to
// all members. Clients run the deterministic sim from the same turn stream.
// A slow client therefore delays only itself (its commands land in later
// turns) and never stalls the others.
type LockstepConfig struct {
	// TurnEvery is the number of room ticks per turn (default 1). Clients
	// run their own sim tick rate; the turn rate is TickRate/TurnEvery.
	TurnEvery int
	// Delay before turn 0 is finalised (gives clients time to load).
	Delay time.Duration
	// HashEvery asks clients to report a state hash after every Nth turn
	// (0 = never). Hashes from different players are compared; a mismatch
	// is broadcast as "ls.desync" {turn} and passed to DesyncHandler.
	HashEvery int
	// MaxTurnBytes caps one player's command bytes per turn (default 2048);
	// commands beyond it wait for the next turn.
	MaxTurnBytes int
	// Params is game data sent to every client in ls.start (map, seed...).
	Params any
	// RejoinWindow, when non-zero, keeps the slot of a player whose
	// connection drops for this long: the turn clock pauses (no turns are
	// finalised, so every client freezes at the same point) and "ls.pause"
	// is broadcast. If they reconnect and rejoin the room in time they get
	// the turn log, fast-forward, and play resumes; otherwise the server
	// surrenders for them. Zero: a dropped player surrenders at once.
	RejoinWindow time.Duration
	// ResumeDelay is the countdown before play continues after a pause
	// (default 3s).
	ResumeDelay time.Duration
	// SyncTimeout caps how long a rejoining client may take to fast-forward
	// before play resumes without it (default 30s).
	SyncTimeout time.Duration
}

// LockstepCmd is one relayed command. An empty Data is a surrender, which
// the server also injects when a player leaves mid-match.
type LockstepCmd struct {
	Slot int
	Data []byte
}

// TurnHandler is told about each finalised lockstep turn that has commands.
type TurnHandler interface {
	OnTurn(r *Room, turn uint32, cmds []LockstepCmd)
}

// DesyncHandler is told when players report different hashes for a turn.
type DesyncHandler interface {
	OnDesync(r *Room, turn uint32, hashes map[int]uint32)
}

type lsSlot struct {
	player  *Player
	id      string
	name    string
	pslot   int // the player's room slot, restored on rejoin
	pending [][]byte
	gone    bool
	// Rejoin state: dropped (waiting for a reconnect) or syncing (rejoined,
	// fast-forwarding); either pauses the turn clock until deadline.
	dropped  bool
	syncing  bool
	deadline uint64
}

func (s *lsSlot) waiting() bool { return s.dropped || s.syncing }

type lockstep struct {
	cfg       LockstepConfig
	startTick uint64
	next      uint32 // next turn to finalise
	slots     []*lsSlot
	infos     []rbSlotInfo
	log       *wire.Writer // varu turnDelta, u8 n, n × (u8 slot, varu len, bytes)
	logLast   int64
	hashes    map[uint32]map[int]uint32
	paused    bool
	resumeAt  uint64 // no turn is finalised before this tick
}

// StartLockstep begins a lockstep session with the current players as slots
// 0..n-1. Requires a tick rate. Each member receives "ls.start"
// {startAt, turnRate, slot, slots, params}; spectators who join later also
// get the turn log so far and fast-forward through it.
func (r *Room) StartLockstep(cfg LockstepConfig) {
	if r.tickRate <= 0 {
		panic("game: StartLockstep requires SetTickRate")
	}
	if cfg.TurnEvery <= 0 {
		cfg.TurnEvery = 1
	}
	if cfg.MaxTurnBytes <= 0 {
		cfg.MaxTurnBytes = 2048
	}
	if cfg.ResumeDelay <= 0 {
		cfg.ResumeDelay = 3 * time.Second
	}
	if cfg.SyncTimeout <= 0 {
		cfg.SyncTimeout = 30 * time.Second
	}
	ls := &lockstep{
		cfg: cfg, startTick: r.tick + 1 + uint64(cfg.Delay/r.tickDur),
		log: wire.NewWriter(1024), logLast: -1, hashes: map[uint32]map[int]uint32{},
	}
	for i, p := range r.players {
		ls.slots = append(ls.slots, &lsSlot{player: p, id: p.ID, name: p.Name, pslot: p.Slot})
		ls.infos = append(ls.infos, rbSlotInfo{i, p.ID, p.Name})
	}
	r.ls = ls
	for i, s := range ls.slots {
		s.player.Session.SendEvent("ls.start", ls.startMsg(r, i, false))
	}
	for _, p := range r.spectators {
		p.Session.SendEvent("ls.start", ls.startMsg(r, -1, false))
	}
}

// StopLockstep ends the session and broadcasts "ls.end" with result.
func (r *Room) StopLockstep(result any) {
	if r.ls == nil {
		return
	}
	for _, s := range r.ls.slots {
		if s.dropped {
			r.srv.clearRejoin(s.id, r)
		}
	}
	r.ls = nil
	r.Broadcast("ls.end", result)
}

// LockstepActive reports whether a lockstep session is running.
func (r *Room) LockstepActive() bool { return r.ls != nil }

// LockstepTurn returns the next turn the server will finalise.
func (r *Room) LockstepTurn() uint32 {
	if r.ls == nil {
		return 0
	}
	return r.ls.next
}

// LockstepSlot returns p's slot in the running session, or -1.
func (r *Room) LockstepSlot(p *Player) int {
	if r.ls == nil {
		return -1
	}
	for i, s := range r.ls.slots {
		if s.player == p {
			return i
		}
	}
	return -1
}

func (ls *lockstep) startMsg(r *Room, slot int, withLog bool) map[string]any {
	m := map[string]any{
		"startAt": r.TickTime(ls.startTick), "turnRate": float64(r.tickRate) / float64(ls.cfg.TurnEvery),
		"slot": slot, "slots": ls.infos, "params": ls.cfg.Params, "hashEvery": ls.cfg.HashEvery,
	}
	if withLog {
		m["log"] = base64.StdEncoding.EncodeToString(ls.log.B)
		m["logTurns"] = ls.next
	}
	if ls.paused {
		m["pause"] = ls.pauseMsg(r)
	}
	return m
}

// pauseMsg lists the slots play is waiting for: {waiting: [{slot, name,
// state: "dropped"|"syncing", until (server ms)}]}.
func (ls *lockstep) pauseMsg(r *Room) map[string]any {
	var w []map[string]any
	for i, s := range ls.slots {
		if !s.waiting() {
			continue
		}
		state := "dropped"
		if s.syncing {
			state = "syncing"
		}
		w = append(w, map[string]any{"slot": i, "name": s.name, "state": state, "until": r.TickTime(s.deadline)})
	}
	return map[string]any{"waiting": w}
}

// drop keeps a disconnected player's slot open for RejoinWindow. Returns
// false if the session doesn't allow rejoining (the caller surrenders).
func (ls *lockstep) drop(r *Room, p *Player) bool {
	if ls.cfg.RejoinWindow <= 0 {
		return false
	}
	_, s := ls.slotOf(p)
	if s == nil || s.gone {
		return false
	}
	s.player, s.dropped, s.syncing = nil, true, false
	s.deadline = r.tick + uint64(ls.cfg.RejoinWindow/r.tickDur)
	r.srv.setRejoin(s.id, r)
	ls.paused = true
	r.Broadcast("ls.pause", ls.pauseMsg(r))
	return true
}

// rejoinSlot returns the dropped slot waiting for player id, or -1.
func (ls *lockstep) rejoinSlot(id string) int {
	for i, s := range ls.slots {
		if s.dropped && s.id == id {
			return i
		}
	}
	return -1
}

// rejoin gives slot i to p, who now fast-forwards through the log.
func (ls *lockstep) rejoin(r *Room, i int, p *Player) {
	s := ls.slots[i]
	s.player, s.dropped, s.syncing = p, false, true
	s.deadline = r.tick + uint64(ls.cfg.SyncTimeout/r.tickDur)
	r.srv.clearRejoin(s.id, r)
	p.Session.SendEvent("ls.start", ls.startMsg(r, i, true))
	r.Broadcast("ls.pause", ls.pauseMsg(r))
}

// ready: a rejoined player has caught up.
func (ls *lockstep) ready(r *Room, p *Player) {
	if _, s := ls.slotOf(p); s != nil && s.syncing {
		s.syncing = false
		ls.update(r)
	}
}

// update expires deadlines and resumes play once nobody is waited for.
// Called every tick while paused.
func (ls *lockstep) update(r *Room) {
	changed := false
	for _, s := range ls.slots {
		if !s.waiting() || r.tick < s.deadline {
			continue
		}
		changed = true
		if s.dropped {
			// Didn't come back in time: surrender for them.
			s.dropped, s.gone = false, true
			s.pending = append(s.pending, nil)
			r.srv.clearRejoin(s.id, r)
		} else {
			s.syncing = false // too slow to catch up: it continues from wherever it is
		}
	}
	for _, s := range ls.slots {
		if s.waiting() {
			if changed {
				r.Broadcast("ls.pause", ls.pauseMsg(r))
			}
			return
		}
	}
	// Resume: turn `next` is finalised ResumeDelay from now; startTick is
	// moved so turn timing stays startTick + turn*TurnEvery.
	ls.paused = false
	ls.resumeAt = r.tick + uint64(ls.cfg.ResumeDelay/r.tickDur)
	ls.startTick = ls.resumeAt - uint64(ls.next)*uint64(ls.cfg.TurnEvery)
	r.Broadcast("ls.resume", map[string]any{"startAt": r.TickTime(ls.startTick), "resumeAt": r.TickTime(ls.resumeAt)})
	if len(r.players) == 0 && len(r.spectators) == 0 {
		r.Close()
	}
}

func (ls *lockstep) slotOf(p *Player) (int, *lsSlot) {
	for i, s := range ls.slots {
		if s.player == p {
			return i, s
		}
	}
	return -1, nil
}

// leave queues a surrender for a player who left.
func (ls *lockstep) leave(p *Player) {
	if _, s := ls.slotOf(p); s != nil && !s.gone {
		s.gone = true
		s.pending = append(s.pending, nil)
	}
}

// cmd handles LS_CMD: the rest of the frame is one command.
func (ls *lockstep) cmd(p *Player, b []byte) {
	_, s := ls.slotOf(p)
	if s == nil || s.gone || len(s.pending) >= 64 {
		return
	}
	s.pending = append(s.pending, b)
}

// hash handles LS_HASH: u32 turn, u32 hash.
func (ls *lockstep) hash(r *Room, p *Player, b []byte) {
	i, s := ls.slotOf(p)
	if s == nil || ls.cfg.HashEvery <= 0 {
		return
	}
	rd := wire.NewReader(b)
	turn, h := rd.U32(), rd.U32()
	if rd.Err() != nil || turn >= ls.next || ls.next-turn > 10000 {
		return
	}
	m := ls.hashes[turn]
	if m == nil {
		m = map[int]uint32{}
		ls.hashes[turn] = m
	}
	m[i] = h
	active := 0
	for _, s := range ls.slots {
		if !s.gone {
			active++
		}
	}
	if len(m) < active {
		return
	}
	delete(ls.hashes, turn)
	var first uint32
	n := 0
	for _, v := range m {
		if n > 0 && v != first {
			r.Broadcast("ls.desync", map[string]any{"turn": turn})
			if dh, ok := r.handler.(DesyncHandler); ok {
				dh.OnDesync(r, turn, m)
			}
			return
		}
		first = v
		n++
	}
}

func (ls *lockstep) step(r *Room) {
	if ls.paused {
		ls.update(r)
		return
	}
	if r.tick < ls.resumeAt || (r.tick-ls.startTick)%uint64(ls.cfg.TurnEvery) != 0 {
		return
	}
	turn := ls.next
	var cmds []LockstepCmd
	for i, s := range ls.slots {
		used := 0
		k := 0
		for ; k < len(s.pending) && k < 32; k++ {
			c := s.pending[k]
			if used > 0 && used+len(c) > ls.cfg.MaxTurnBytes {
				break
			}
			used += len(c)
			cmds = append(cmds, LockstepCmd{i, c})
		}
		s.pending = s.pending[k:]
	}
	w := wire.NewWriter(8)
	w.U8(wire.OpLSTurn)
	w.U32(turn)
	w.U8(uint8(len(cmds)))
	for _, c := range cmds {
		w.U8(uint8(c.Slot))
		w.VarU(uint64(len(c.Data)))
		w.Bytes(c.Data)
	}
	if len(cmds) > 0 {
		ls.log.VarU(uint64(int64(turn) - ls.logLast))
		ls.logLast = int64(turn)
		ls.log.Bytes(w.B[5:])
	}
	for _, p := range r.Members() {
		p.Session.SendBinary(w.B)
	}
	ls.next++
	// Forget hash reports that can no longer complete.
	if len(ls.hashes) > 64 {
		for t := range ls.hashes {
			if ls.next-t > 600 {
				delete(ls.hashes, t)
			}
		}
	}
	if len(cmds) > 0 {
		if h, ok := r.handler.(TurnHandler); ok {
			h.OnTurn(r, turn, cmds)
		}
	}
}
