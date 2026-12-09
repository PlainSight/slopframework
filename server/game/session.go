package game

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/plainsight/slopframework/server/auth"
	"github.com/plainsight/slopframework/server/wire"
)

// Session is one authenticated WebSocket connection.
type Session struct {
	srv      *Server
	conn     *websocket.Conn
	ID       uint64
	PlayerID string
	Name     string

	out       chan outMsg
	room      atomic.Pointer[Room]
	ctx       context.Context
	cancel    context.CancelFunc
	closeOnce sync.Once
}

type outMsg struct {
	binary bool
	data   []byte
}

type inMsg struct {
	T     string          `json:"t"`
	Token string          `json:"token"`
	V     int             `json:"v"`
	ID    int64           `json:"id"`
	M     string          `json:"m"`
	A     json.RawMessage `json:"a"`
	E     string          `json:"e"`
	D     json.RawMessage `json:"d"`
	C     float64         `json:"c"`
}

func newSession(s *Server, c *websocket.Conn) *Session {
	return &Session{srv: s, conn: c, ID: s.nextID.Add(1), out: make(chan outMsg, 512)}
}

// Room returns the room the session is in (as player or spectator), or nil.
func (s *Session) Room() *Room { return s.room.Load() }

// Context is cancelled when the session ends.
func (s *Session) Context() context.Context { return s.ctx }

func (s *Session) run(parent context.Context) {
	s.ctx, s.cancel = context.WithCancel(context.Background())
	defer s.cancel()
	go s.writeLoop()

	// First message must be hello with a valid token.
	hctx, hcancel := context.WithTimeout(s.ctx, 10*time.Second)
	typ, data, err := s.conn.Read(hctx)
	hcancel()
	if err != nil {
		s.closeWith(websocket.StatusPolicyViolation, "expected hello")
		return
	}
	var hello inMsg
	if typ != websocket.MessageText || json.Unmarshal(data, &hello) != nil || hello.T != "hello" {
		s.closeWith(websocket.StatusPolicyViolation, "expected hello")
		return
	}
	claims, err := auth.Verify(s.srv.pub, hello.Token, s.srv.cfg.Name, time.Now())
	if err != nil {
		s.fatal(4001, "auth: "+err.Error())
		return
	}
	s.PlayerID, s.Name = claims.Sub, claims.Name
	s.srv.register(s)
	defer s.srv.unregister(s)
	defer s.dropRoom()
	welcome := map[string]any{
		"t":      "welcome",
		"player": map[string]string{"id": s.PlayerID, "name": s.Name},
		"server": map[string]string{"name": s.srv.cfg.Name},
		"time":   Now(),
	}
	if id := s.srv.rejoinRoom(s.PlayerID); id != "" {
		welcome["rejoin"] = id // a match is holding this player's slot
	}
	s.sendJSON(welcome)

	for {
		typ, data, err := s.conn.Read(s.ctx)
		if err != nil {
			return
		}
		if typ == websocket.MessageBinary {
			s.handleBinary(data)
			continue
		}
		var m inMsg
		if json.Unmarshal(data, &m) != nil {
			continue
		}
		switch m.T {
		case "ping":
			s.sendJSON(map[string]any{"t": "pong", "c": m.C, "s": Now()})
		case "rpc":
			s.handleRPC(m)
		case "msg":
			if r := s.Room(); r != nil {
				r.deliverMessage(s, m.E, m.D)
			}
		}
	}
}

func (s *Session) handleRPC(m inMsg) {
	respond := func(result any, err error) {
		if err != nil {
			s.sendJSON(map[string]any{"t": "res", "id": m.ID, "ok": false, "err": err.Error()})
			return
		}
		s.sendJSON(map[string]any{"t": "res", "id": m.ID, "ok": true, "r": result})
	}
	if len(m.M) > 5 && m.M[:5] == "room." {
		respond(s.srv.builtinRPC(s, m.M, m.A))
		return
	}
	if r := s.Room(); r != nil && r.tryRPC(s, m.M, m.A, respond) {
		return
	}
	s.srv.mu.Lock()
	fn := s.srv.rpcs[m.M]
	s.srv.mu.Unlock()
	if fn == nil {
		respond(nil, errors.New("unknown method "+m.M))
		return
	}
	respond(safeCall(fn, &Call{Session: s, Method: m.M, Args: m.A}))
}

func safeCall(fn RPCFunc, c *Call) (res any, err error) {
	defer func() {
		if p := recover(); p != nil {
			c.Session.srv.log.Error("rpc panic", "method", c.Method, "panic", p)
			err = errors.New("internal error")
		}
	}()
	return fn(c)
}

func (s *Session) handleBinary(data []byte) {
	if len(data) == 0 {
		return
	}
	r := s.Room()
	if r == nil {
		return
	}
	switch data[0] {
	case wire.OpRBInput, wire.OpRelay, wire.OpUser, wire.OpInput, wire.OpLSCmd, wire.OpLSHash:
		cp := append([]byte(nil), data...)
		r.deliverBinary(s, cp)
	}
}

func (s *Session) leaveRoom() {
	if r := s.Room(); r != nil {
		r.leave(s)
	}
}

// dropRoom: the connection closed.
func (s *Session) dropRoom() {
	if r := s.Room(); r != nil {
		r.drop(s)
	}
}

func (s *Session) writeLoop() {
	for {
		select {
		case <-s.ctx.Done():
			return
		case m := <-s.out:
			ctx, cancel := context.WithTimeout(s.ctx, 5*time.Second)
			typ := websocket.MessageText
			if m.binary {
				typ = websocket.MessageBinary
			}
			err := s.conn.Write(ctx, typ, m.data)
			cancel()
			if err != nil {
				s.cancel()
				return
			}
		}
	}
}

func (s *Session) enqueue(m outMsg) {
	select {
	case s.out <- m:
	default:
		// Client cannot keep up: drop the connection rather than block a room.
		go s.closeWith(websocket.StatusPolicyViolation, "send buffer overflow")
	}
}

func (s *Session) sendJSON(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		s.srv.log.Error("marshal", "err", err)
		return
	}
	s.enqueue(outMsg{data: b})
}

// SendEvent pushes {t:"evt", e, d} to the client (client.on(event, fn)).
func (s *Session) SendEvent(event string, data any) {
	s.sendJSON(map[string]any{"t": "evt", "e": event, "d": data})
}

// SendBinary sends a raw binary frame. The first byte must be an opcode.
func (s *Session) SendBinary(b []byte) { s.enqueue(outMsg{binary: true, data: b}) }

// SendUser sends a game-defined binary message (client.onBinary(type, fn)).
func (s *Session) SendUser(typ uint16, payload []byte) {
	w := wire.NewWriter(3 + len(payload))
	w.U8(wire.OpUser)
	w.U16(typ)
	w.Bytes(payload)
	s.SendBinary(w.B)
}

// fatal writes an error message synchronously and closes the connection.
func (s *Session) fatal(code websocket.StatusCode, msg string) {
	b, _ := json.Marshal(map[string]any{"t": "err", "err": msg})
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	s.conn.Write(ctx, websocket.MessageText, b)
	s.conn.Close(code, msg)
}

// Close ends the session.
func (s *Session) Close() { s.closeWith(websocket.StatusNormalClosure, "") }

func (s *Session) closeWith(code websocket.StatusCode, reason string) {
	s.closeOnce.Do(func() {
		go func() {
			// Give the writer a moment to flush a final error message.
			time.Sleep(50 * time.Millisecond)
			s.conn.Close(code, reason)
			if s.cancel != nil {
				s.cancel()
			}
		}()
	})
}
