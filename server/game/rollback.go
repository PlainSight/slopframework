package game

import (
	"encoding/base64"
	"time"

	"github.com/plainsight/slopframework/server/wire"
)

// RollbackConfig configures a server-clocked rollback session.
type RollbackConfig struct {
	// Delay before frame 0 is finalised. Gives clients time to receive rb.start.
	Delay time.Duration
	// HashEvery sends RB_HASH every N frames if Hash is set.
	HashEvery int
	// Hash returns a checksum of the authoritative state after the frame just stepped.
	Hash func() uint32
	// Params is game data sent to every client in rb.start (seed, mode...).
	Params any
	// Spectators streams canonical frames (and hashes) to spectators, who
	// simulate the match themselves. The server keeps the full input history
	// and sends it in rb.start to spectators who join mid-match, so no
	// game-specific snapshot code is needed.
	Spectators bool
}

const rbRing = 256
const rbMaxAhead = 240

type rbSlot struct {
	player  *Player
	frames  [rbRing]uint32
	inputs  [rbRing]uint32
	has     [rbRing]bool
	last    uint32
	latest  int64 // newest frame received from the client
	forfeit bool
}

type rollback struct {
	startTick uint64
	next      uint32
	slots     []*rbSlot
	cfg       RollbackConfig
	buf       []uint32
	history   []uint32 // n inputs per finalised frame (only with cfg.Spectators)
	infos     any
}

type rbSlotInfo struct {
	Slot int    `json:"slot"`
	ID   string `json:"id"`
	Name string `json:"name"`
}

// RollbackSlot returns the rollback slot index of p in the running session, or -1.
func (r *Room) RollbackSlot(p *Player) int {
	if r.rb == nil {
		return -1
	}
	for i, s := range r.rb.slots {
		if s.player == p {
			return i
		}
	}
	return -1
}

// RollbackFrame returns the next frame the server will finalise.
func (r *Room) RollbackFrame() uint32 {
	if r.rb == nil {
		return 0
	}
	return r.rb.next
}

// StartRollback begins a rollback session with the current players (in slot
// order) as rollback slots 0..n-1. Requires a tick rate (the frame rate).
// Each client receives rb.start {startAt, tickRate, slot, slots, params}.
func (r *Room) StartRollback(cfg RollbackConfig) {
	if r.tickRate <= 0 {
		panic("game: StartRollback requires SetTickRate")
	}
	delayTicks := uint64(cfg.Delay / r.tickDur)
	rb := &rollback{startTick: r.tick + 1 + delayTicks, cfg: cfg}
	infos := []rbSlotInfo{}
	for i, p := range r.players {
		rb.slots = append(rb.slots, &rbSlot{player: p, latest: -1})
		infos = append(infos, rbSlotInfo{i, p.ID, p.Name})
	}
	rb.infos = infos
	rb.buf = make([]uint32, len(rb.slots))
	r.rb = rb
	for i, s := range rb.slots {
		s.player.Session.SendEvent("rb.start", rb.startMsg(r, i, false))
	}
	for _, p := range r.spectators {
		p.Session.SendEvent("rb.start", rb.startMsg(r, -1, false))
	}
}

func (rb *rollback) startMsg(r *Room, slot int, withHistory bool) map[string]any {
	m := map[string]any{
		"startAt": r.TickTime(rb.startTick), "tickRate": r.tickRate, "slot": slot,
		"slots": rb.infos, "params": rb.cfg.Params,
	}
	if withHistory {
		m["history"] = base64.StdEncoding.EncodeToString(EncodeInputHistory(rb.history, len(rb.slots)))
		m["historyFrames"] = len(rb.history) / max(1, len(rb.slots))
	}
	return m
}

// addSpectator sends a late-joining spectator the session start (and the
// input history when spectators are streamed).
func (rb *rollback) addSpectator(r *Room, p *Player) {
	p.Session.SendEvent("rb.start", rb.startMsg(r, -1, rb.cfg.Spectators))
}

// EncodeInputHistory run-length encodes frames of n inputs each:
// repeated (VarU runLength, n × VarU input). Decoded by codec.js decodeInputHistory.
func EncodeInputHistory(history []uint32, n int) []byte {
	w := wire.NewWriter(64)
	if n == 0 {
		return w.B
	}
	frames := len(history) / n
	for f := 0; f < frames; {
		row := history[f*n : f*n+n]
		run := 1
		for f+run < frames && equalInputs(history[(f+run)*n:(f+run)*n+n], row) {
			run++
		}
		w.VarU(uint64(run))
		for _, v := range row {
			w.VarU(uint64(v))
		}
		f += run
	}
	return w.B
}

func equalInputs(a, b []uint32) bool {
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// StopRollback ends the session and broadcasts rb.end with result.
func (r *Room) StopRollback(result any) {
	if r.rb == nil {
		return
	}
	r.rb = nil
	r.Broadcast("rb.end", result)
}

// RollbackActive reports whether a rollback session is running.
func (r *Room) RollbackActive() bool { return r.rb != nil }

func (rb *rollback) slotOf(p *Player) *rbSlot {
	for _, s := range rb.slots {
		if s.player == p {
			return s
		}
	}
	return nil
}

func (rb *rollback) forfeit(p *Player) {
	if s := rb.slotOf(p); s != nil {
		s.forfeit = true
	}
}

// input handles RB_INPUT payload: u32 firstFrame, u8 count, count × u32.
func (rb *rollback) input(p *Player, b []byte) {
	s := rb.slotOf(p)
	if s == nil || s.forfeit {
		return
	}
	rd := wire.NewReader(b)
	first := rd.U32()
	n := int(rd.U8())
	for i := 0; i < n; i++ {
		v := rd.U32()
		if rd.Err() != nil {
			return
		}
		f := first + uint32(i)
		if f < rb.next || f >= rb.next+rbMaxAhead {
			continue
		}
		idx := f % rbRing
		s.frames[idx], s.inputs[idx], s.has[idx] = f, v&^wire.InputForfeit, true
	}
	if last := int64(first) + int64(n) - 1; n > 0 && last > s.latest {
		s.latest = last
	}
}

func (rb *rollback) step(r *Room) {
	f := rb.next
	for i, s := range rb.slots {
		idx := f % rbRing
		if s.has[idx] && s.frames[idx] == f {
			s.last = s.inputs[idx]
			s.has[idx] = false
		}
		in := s.last
		if s.forfeit {
			in |= wire.InputForfeit
		}
		rb.buf[i] = in
	}
	n := len(rb.slots)
	if rb.cfg.Spectators {
		rb.history = append(rb.history, rb.buf...)
		if len(r.spectators) > 0 {
			w := wire.NewWriter(8 + 4*n)
			w.U8(wire.OpRBFrame)
			w.U32(f)
			w.I16(0)
			w.U8(uint8(n))
			for _, in := range rb.buf {
				w.U32(in)
			}
			for _, p := range r.spectators {
				p.Session.SendBinary(w.B)
			}
		}
	}
	for _, s := range rb.slots {
		if s.forfeit {
			continue
		}
		slack := s.latest - int64(f)
		if slack > 32767 {
			slack = 32767
		} else if slack < -32768 {
			slack = -32768
		}
		w := wire.NewWriter(8 + 4*n)
		w.U8(wire.OpRBFrame)
		w.U32(f)
		w.I16(int16(slack))
		w.U8(uint8(n))
		for _, in := range rb.buf {
			w.U32(in)
		}
		s.player.Session.SendBinary(w.B)
	}
	rb.next++
	if h, ok := r.handler.(FrameHandler); ok {
		h.OnFrame(r, f, rb.buf)
	}
	// The handler may have stopped the session.
	if r.rb != rb {
		return
	}
	if rb.cfg.Hash != nil && rb.cfg.HashEvery > 0 && (f+1)%uint32(rb.cfg.HashEvery) == 0 {
		w := wire.NewWriter(9)
		w.U8(wire.OpRBHash)
		w.U32(f)
		w.U32(rb.cfg.Hash())
		for _, s := range rb.slots {
			if !s.forfeit {
				s.player.Session.SendBinary(w.B)
			}
		}
		if rb.cfg.Spectators {
			for _, p := range r.spectators {
				p.Session.SendBinary(w.B)
			}
		}
	}
}
