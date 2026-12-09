package game

import (
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"sync"
	"time"

	"github.com/plainsight/slopframework/server/wire"
)

// RoomHandler is implemented by games. Init runs on the room goroutine when
// the room is created; use it to configure the room (tick rate, RPCs...).
//
// Optional interfaces a handler may also implement:
// JoinHandler, JoinedHandler, LeaveHandler, TickHandler, MessageHandler, BinaryHandler,
// FrameHandler, CloseHandler.
type RoomHandler interface {
	Init(r *Room)
}

// JoinHandler may reject a player (return an error) before they are added.
// Spectators are not passed through OnJoin.
type JoinHandler interface {
	OnJoin(r *Room, p *Player) error
}

// JoinedHandler is told after a player or spectator has been added (the room
// update has not been published yet; Players() includes p).
type JoinedHandler interface {
	OnJoined(r *Room, p *Player)
}

// LeaveHandler is told after a player or spectator has left.
type LeaveHandler interface {
	OnLeave(r *Room, p *Player)
}

// TickHandler is called every tick when a tick rate is set.
type TickHandler interface {
	OnTick(r *Room, tick uint64)
}

// MessageHandler receives client JSON room messages (client.send(event, data)).
type MessageHandler interface {
	OnMessage(r *Room, p *Player, event string, data json.RawMessage)
}

// BinaryHandler receives client USER binary messages (client.sendBinary(type, payload)).
type BinaryHandler interface {
	OnBinary(r *Room, p *Player, typ uint16, payload []byte)
}

// FrameHandler receives each canonical rollback frame (step your authoritative sim here).
type FrameHandler interface {
	OnFrame(r *Room, frame uint32, inputs []uint32)
}

// DropHandler is told, instead of OnLeave, when a player's connection drops
// mid-match and the lockstep session holds their slot for a rejoin. If they
// don't come back, the session surrenders for them (an empty command).
type DropHandler interface {
	OnDrop(r *Room, p *Player)
}

// RejoinHandler is told when a dropped player takes their slot back.
type RejoinHandler interface {
	OnRejoin(r *Room, p *Player)
}

// CloseHandler is told when the room shuts down.
type CloseHandler interface {
	OnClose(r *Room)
}

// Player is a member of a room (a playing slot or a spectator).
type Player struct {
	Session   *Session
	ID        string
	Name      string
	Slot      int // stable seat index for players; -1 for spectators
	Spectator bool
	Ready     bool
	// Data is free for the game to use.
	Data any
}

// Room is a match instance. All methods must be called from the room
// goroutine (inside handler callbacks, room RPCs, or functions passed to Do),
// except Do itself.
type Room struct {
	srv        *Server
	ID         string
	Code       string
	Kind       string
	Private    bool
	MaxPlayers int
	// Phase is a free-form label shown in listings and room.update (e.g. "lobby").
	Phase string
	// Meta is game-defined data published with room.update.
	Meta any
	// Open reports whether new players may join (spectators always may).
	Open bool

	handler    RoomHandler
	players    []*Player
	spectators []*Player
	mailbox    chan func()
	done       chan struct{}
	closed     bool

	tickRate int
	tickDur  time.Duration
	tick     uint64
	epoch    time.Time
	resetT   chan struct{}

	rpcs  map[string]RPCFunc
	rb    *rollback
	ss    *stateSync
	iq    *inputQueue
	ls    *lockstep
	relay bool

	sum RoomSummary // guarded by srv.mu
}

func newRoom(s *Server, kind, code string, private bool, max int, h RoomHandler) *Room {
	r := &Room{
		srv: s, ID: randomCode(10), Code: code, Kind: kind, Private: private,
		MaxPlayers: max, Phase: "lobby", Open: true, handler: h,
		mailbox: make(chan func(), 1024), done: make(chan struct{}),
		resetT: make(chan struct{}, 1), rpcs: map[string]RPCFunc{},
	}
	r.sum = RoomSummary{ID: r.ID, Code: code, Kind: kind, Phase: r.Phase, Max: max, Open: true}
	return r
}

func (r *Room) start() {
	go r.run()
	r.Do(func() { r.handler.Init(r); r.updateSummary() })
}

// Server returns the owning server.
func (r *Room) Server() *Server { return r.srv }

// Do schedules fn on the room goroutine. Safe from any goroutine.
func (r *Room) Do(fn func()) bool {
	select {
	case r.mailbox <- fn:
		return true
	case <-r.done:
		return false
	}
}

// After runs fn on the room goroutine after d.
func (r *Room) After(d time.Duration, fn func()) {
	time.AfterFunc(d, func() {
		r.Do(func() {
			if !r.closed {
				fn()
			}
		})
	})
}

// SetTickRate starts (hz > 0) or stops (0) the room tick.
func (r *Room) SetTickRate(hz int) {
	r.tickRate = hz
	if hz > 0 {
		r.tickDur = time.Second / time.Duration(hz)
		r.epoch = time.Now()
		r.tick = 0
	}
	select {
	case r.resetT <- struct{}{}:
	default:
	}
}

// TickRate returns the current tick rate.
func (r *Room) TickRate() int { return r.tickRate }

// Tick returns the current tick number.
func (r *Room) Tick() uint64 { return r.tick }

// TickTime returns the server time (unix ms) at which tick n happens.
func (r *Room) TickTime(n uint64) float64 {
	return float64(r.epoch.Add(time.Duration(n)*r.tickDur).UnixNano()) / 1e6
}

func (r *Room) run() {
	timer := time.NewTimer(time.Hour)
	defer timer.Stop()
	for {
		var tc <-chan time.Time
		var next time.Time
		if r.tickRate > 0 {
			next = r.epoch.Add(time.Duration(r.tick+1) * r.tickDur)
			timer.Reset(time.Until(next))
			tc = timer.C
		} else {
			timer.Stop()
		}
		select {
		case fn := <-r.mailbox:
			r.safe(fn)
		case <-r.resetT:
		case <-tc:
			catchUp := 0
			for r.tickRate > 0 && !time.Now().Before(r.epoch.Add(time.Duration(r.tick+1)*r.tickDur)) {
				r.tick++
				r.safe(r.doTick)
				if catchUp++; catchUp > 30 {
					// Hopelessly behind (e.g. host was suspended): skip ahead.
					r.srv.log.Warn("room tick overrun, skipping", "room", r.ID)
					r.epoch = time.Now().Add(-time.Duration(r.tick) * r.tickDur)
					break
				}
			}
		case <-r.done:
			return
		}
		if r.closed {
			return
		}
	}
}

func (r *Room) safe(fn func()) {
	defer func() {
		if p := recover(); p != nil {
			r.srv.log.Error("room panic", "room", r.ID, "panic", p)
		}
	}()
	fn()
}

func (r *Room) doTick() {
	if h, ok := r.handler.(TickHandler); ok {
		h.OnTick(r, r.tick)
	}
	if r.rb != nil && r.tick >= r.rb.startTick {
		r.rb.step(r)
	}
	if r.ls != nil && (r.ls.paused || r.tick >= r.ls.startTick) {
		r.ls.step(r)
	}
	if r.ss != nil && r.tick%uint64(r.ss.every) == 0 {
		r.ss.send(r)
	}
}

// Players returns the playing members ordered by slot.
func (r *Room) Players() []*Player { return r.players }

// Spectators returns spectating members.
func (r *Room) Spectators() []*Player { return r.spectators }

// Members returns players then spectators.
func (r *Room) Members() []*Player {
	return append(append([]*Player{}, r.players...), r.spectators...)
}

// PlayerByID finds a member by player id.
func (r *Room) PlayerByID(id string) *Player {
	for _, p := range r.Members() {
		if p.ID == id {
			return p
		}
	}
	return nil
}

// HandleRPC registers a room RPC (runs on the room goroutine). Clients call it
// with client.rpc(method, args) while in the room.
func (r *Room) HandleRPC(method string, fn RPCFunc) { r.rpcs[method] = fn }

// sync runs fn on the room goroutine and waits. It returns false if the room
// closed before fn completed.
func (r *Room) sync(fn func()) bool {
	doneCh := make(chan struct{})
	if !r.Do(func() { defer close(doneCh); fn() }) {
		return false
	}
	select {
	case <-doneCh:
		return true
	case <-r.done:
		select {
		case <-doneCh:
			return true
		case <-time.After(100 * time.Millisecond):
			return false
		}
	}
}

// tryRPC runs a room RPC if one is registered for m. It returns false (without
// responding) when the room has no such RPC.
func (r *Room) tryRPC(s *Session, m string, args json.RawMessage, respond func(any, error)) bool {
	found := false
	var once sync.Once
	reply := func(v any, err error) { once.Do(func() { respond(v, err) }) }
	ran := r.sync(func() {
		fn := r.rpcs[m]
		if fn == nil {
			return
		}
		found = true
		p := r.memberBySession(s)
		if p == nil {
			reply(nil, errors.New("not in room"))
			return
		}
		reply(safeCall(fn, &Call{Session: s, Room: r, Player: p, Method: m, Args: args}))
	})
	return ran && found
}

func (r *Room) memberBySession(s *Session) *Player {
	for _, p := range r.players {
		if p.Session == s {
			return p
		}
	}
	for _, p := range r.spectators {
		if p.Session == s {
			return p
		}
	}
	return nil
}

// Broadcast sends an event to every member.
func (r *Room) Broadcast(event string, data any) {
	for _, p := range r.players {
		p.Session.SendEvent(event, data)
	}
	for _, p := range r.spectators {
		p.Session.SendEvent(event, data)
	}
}

// BroadcastBinary sends a raw binary frame to every member except `except` (may be nil).
func (r *Room) BroadcastBinary(b []byte, except *Player) {
	for _, p := range r.Members() {
		if p != except {
			p.Session.SendBinary(b)
		}
	}
}

// BroadcastUser sends a game-defined binary message to every member.
func (r *Room) BroadcastUser(typ uint16, payload []byte) {
	for _, p := range r.Members() {
		p.Session.SendUser(typ, payload)
	}
}

type playerInfo struct {
	Slot  int    `json:"slot"`
	ID    string `json:"id"`
	Name  string `json:"name"`
	Ready bool   `json:"ready"`
}

// RoomInfo is the payload of room.update and of join RPC results.
type RoomInfo struct {
	ID         string       `json:"id"`
	Code       string       `json:"code"`
	Kind       string       `json:"kind"`
	Private    bool         `json:"private"`
	Phase      string       `json:"phase"`
	Open       bool         `json:"open"`
	Max        int          `json:"max"`
	Players    []playerInfo `json:"players"`
	Spectators int          `json:"spectators"`
	Meta       any          `json:"meta"`
}

func (r *Room) info() RoomInfo {
	ps := make([]playerInfo, 0, len(r.players))
	for _, p := range r.players {
		ps = append(ps, playerInfo{p.Slot, p.ID, p.Name, p.Ready})
	}
	return RoomInfo{r.ID, r.Code, r.Kind, r.Private, r.Phase, r.Open, r.MaxPlayers, ps, len(r.spectators), r.Meta}
}

// Publish broadcasts room.update with the current room info and Meta.
func (r *Room) Publish() {
	r.updateSummary()
	r.Broadcast("room.update", r.info())
}

func (r *Room) updateSummary() {
	r.srv.mu.Lock()
	r.sum = RoomSummary{ID: r.ID, Code: r.Code, Kind: r.Kind, Phase: r.Phase, Players: len(r.players),
		Max: r.MaxPlayers, Spectators: len(r.spectators), Open: r.Open && len(r.players) < r.MaxPlayers}
	r.srv.mu.Unlock()
}

// summary must be called with srv.mu held.
func (r *Room) summary() RoomSummary { return r.sum }

// join adds a session; called from a session goroutine, waits for the room.
func (r *Room) join(s *Session, spectate bool) (RoomInfo, error) {
	type res struct {
		info RoomInfo
		err  error
	}
	ch := make(chan res, 1)
	ok := r.sync(func() {
		if r.closed {
			ch <- res{err: errors.New("room closed")}
			return
		}
		p := &Player{Session: s, ID: s.PlayerID, Name: s.Name, Slot: -1, Spectator: spectate}
		// A player whose connection dropped mid-match takes their seat back.
		if !spectate && r.ls != nil {
			if i := r.ls.rejoinSlot(s.PlayerID); i >= 0 {
				p.Slot = r.ls.slots[i].pslot
				r.players = append(r.players, p)
				sort.Slice(r.players, func(i, j int) bool { return r.players[i].Slot < r.players[j].Slot })
				s.room.Store(r)
				r.ls.rejoin(r, i, p)
				if h, ok := r.handler.(RejoinHandler); ok {
					h.OnRejoin(r, p)
				}
				r.Publish()
				ch <- res{info: r.info()}
				return
			}
		}
		if spectate {
			r.spectators = append(r.spectators, p)
		} else {
			if !r.Open {
				ch <- res{err: errors.New("room is not accepting players")}
				return
			}
			if len(r.players) >= r.MaxPlayers {
				ch <- res{err: errors.New("room is full")}
				return
			}
			p.Slot = r.freeSlot()
			if h, ok := r.handler.(JoinHandler); ok {
				if err := h.OnJoin(r, p); err != nil {
					ch <- res{err: err}
					return
				}
			}
			r.players = append(r.players, p)
			sort.Slice(r.players, func(i, j int) bool { return r.players[i].Slot < r.players[j].Slot })
		}
		s.room.Store(r)
		if spectate && r.rb != nil {
			r.rb.addSpectator(r, p)
		}
		if spectate && r.ls != nil {
			p.Session.SendEvent("ls.start", r.ls.startMsg(r, -1, true))
		}
		if h, ok := r.handler.(JoinedHandler); ok {
			h.OnJoined(r, p)
		}
		r.Publish()
		ch <- res{info: r.info()}
	})
	if !ok {
		return RoomInfo{}, errors.New("room closed")
	}
	out := <-ch
	return out.info, out.err
}

func (r *Room) freeSlot() int {
	used := map[int]bool{}
	for _, p := range r.players {
		used[p.Slot] = true
	}
	for i := 0; ; i++ {
		if !used[i] {
			return i
		}
	}
}

// leave removes a session; safe from any goroutine; waits for completion.
func (r *Room) leave(s *Session) {
	r.sync(func() { r.removeSession(s, false) })
	s.room.CompareAndSwap(r, nil)
}

// drop is leave for a connection that closed (rather than an explicit
// leave): a lockstep match with a RejoinWindow keeps the player's slot.
func (r *Room) drop(s *Session) {
	r.sync(func() { r.removeSession(s, true) })
	s.room.CompareAndSwap(r, nil)
}

func (r *Room) removeSession(s *Session, dropped bool) {
	var gone *Player
	for i, p := range r.players {
		if p.Session == s {
			gone = p
			r.players = append(r.players[:i], r.players[i+1:]...)
			break
		}
	}
	if gone == nil {
		for i, p := range r.spectators {
			if p.Session == s {
				gone = p
				r.spectators = append(r.spectators[:i], r.spectators[i+1:]...)
				break
			}
		}
	}
	if gone == nil {
		return
	}
	s.room.CompareAndSwap(r, nil)
	s.SendEvent("room.left", map[string]string{"id": r.ID})
	if r.rb != nil {
		r.rb.forfeit(gone)
	}
	if r.iq != nil {
		delete(r.iq.players, gone)
	}
	held := false
	if r.ls != nil {
		if held = dropped && !gone.Spectator && r.ls.drop(r, gone); !held {
			r.ls.leave(gone)
		}
	}
	if h, ok := r.handler.(DropHandler); ok && held {
		h.OnDrop(r, gone)
	} else if h, ok := r.handler.(LeaveHandler); ok {
		h.OnLeave(r, gone)
	}
	// An empty room stays open while it waits for a dropped player.
	if len(r.players) == 0 && len(r.spectators) == 0 && !(r.ls != nil && r.ls.paused) {
		r.Close()
		return
	}
	r.Publish()
}

// Kick removes a member from the room.
func (r *Room) Kick(p *Player) { r.removeSession(p.Session, false) }

// Close shuts the room down, removing all members.
func (r *Room) Close() {
	if r.closed {
		return
	}
	for _, p := range r.Members() {
		p.Session.room.CompareAndSwap(r, nil)
		p.Session.SendEvent("room.left", map[string]string{"id": r.ID})
	}
	r.players, r.spectators = nil, nil
	r.closed = true
	if r.ls != nil {
		for _, sl := range r.ls.slots {
			if sl.dropped {
				r.srv.clearRejoin(sl.id, r)
			}
		}
	}
	if h, ok := r.handler.(CloseHandler); ok {
		h.OnClose(r)
	}
	r.srv.removeRoom(r)
	close(r.done)
}

func (r *Room) deliverMessage(s *Session, event string, data json.RawMessage) {
	r.Do(func() {
		p := r.memberBySession(s)
		if p == nil {
			return
		}
		if event == "ls.ready" && r.ls != nil {
			r.ls.ready(r, p)
			return
		}
		if h, ok := r.handler.(MessageHandler); ok {
			h.OnMessage(r, p, event, data)
		}
	})
}

func (r *Room) deliverBinary(s *Session, data []byte) {
	r.Do(func() {
		p := r.memberBySession(s)
		if p == nil {
			return
		}
		switch data[0] {
		case wire.OpRBInput:
			if r.rb != nil {
				r.rb.input(p, data[1:])
			}
		case wire.OpInput:
			if r.iq != nil {
				r.iq.receive(p, data[1:])
			}
		case wire.OpLSCmd:
			if r.ls != nil {
				r.ls.cmd(p, data[1:])
			}
		case wire.OpLSHash:
			if r.ls != nil {
				r.ls.hash(r, p, data[1:])
			}
		case wire.OpRelay:
			if r.relay {
				out := make([]byte, 0, len(data)+1)
				out = append(out, wire.OpRelay, byte(p.Slot))
				out = append(out, data[1:]...)
				r.BroadcastBinary(out, p)
			}
		case wire.OpUser:
			if len(data) < 3 {
				return
			}
			if h, ok := r.handler.(BinaryHandler); ok {
				rd := wire.NewReader(data[1:])
				typ := rd.U16()
				h.OnBinary(r, p, typ, rd.Rest())
			}
		}
	})
}

// EnableRelay forwards client RELAY binary payloads to the other members.
func (r *Room) EnableRelay() { r.relay = true }

// --- state sync ---------------------------------------------------------------

type stateSync struct {
	every          int
	encode         func() []byte
	spectatorsOnly bool
}

// EnableStateSync broadcasts encode() as a SNAPSHOT every `everyTicks` ticks.
// Requires a tick rate. Pass spectatorsOnly to skip players.
func (r *Room) EnableStateSync(everyTicks int, spectatorsOnly bool, encode func() []byte) {
	if everyTicks < 1 {
		everyTicks = 1
	}
	r.ss = &stateSync{every: everyTicks, encode: encode, spectatorsOnly: spectatorsOnly}
}

// DisableStateSync stops snapshots.
func (r *Room) DisableStateSync() { r.ss = nil }

func (ss *stateSync) send(r *Room) {
	targets := r.spectators
	if !ss.spectatorsOnly {
		targets = r.Members()
	}
	if len(targets) == 0 {
		return
	}
	payload := ss.encode()
	if payload == nil {
		return
	}
	w := wire.NewWriter(5 + len(payload))
	w.U8(wire.OpSnapshot)
	w.U32(uint32(r.tick))
	w.Bytes(payload)
	for _, p := range targets {
		if r.iq != nil && !p.Spectator {
			r.iq.sendAck(p)
		}
		p.Session.SendBinary(w.B)
	}
}

func (r *Room) String() string { return fmt.Sprintf("room(%s %s)", r.Kind, r.ID) }
