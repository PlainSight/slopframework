package game

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/plainsight/slopframework/server/wire"
)

type lsRoom struct{ turns []LockstepCmd }

func (h *lsRoom) Init(r *Room) { r.SetTickRate(20) }
func (h *lsRoom) OnMessage(r *Room, p *Player, e string, d json.RawMessage) {
	if e == "go" {
		r.StartLockstep(LockstepConfig{TurnEvery: 2, Delay: 50 * time.Millisecond, HashEvery: 5, Params: "map1"})
	}
}
func (h *lsRoom) OnTurn(r *Room, turn uint32, cmds []LockstepCmd) { h.turns = append(h.turns, cmds...) }

type lsTurn struct {
	turn uint32
	cmds []LockstepCmd
}

func readTurn(b []byte) lsTurn {
	rd := wire.NewReader(b)
	t := lsTurn{turn: rd.U32()}
	n := int(rd.U8())
	for i := 0; i < n; i++ {
		s := int(rd.U8())
		l := int(rd.VarU())
		t.cmds = append(t.cmds, LockstepCmd{s, append([]byte(nil), rd.Bytes(l)...)})
	}
	return t
}

// waitCmds reads turns until one carries commands; it checks turns arrive in order.
func waitCmds(t *testing.T, c *tclient, next *uint32) lsTurn {
	t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case m := <-c.bin:
			if m[0] != wire.OpLSTurn {
				continue
			}
			tr := readTurn(m[1:])
			if tr.turn != *next {
				t.Fatalf("turn %d, want %d", tr.turn, *next)
			}
			*next++
			if len(tr.cmds) > 0 {
				return tr
			}
		case <-deadline:
			t.Fatal("no turn with commands")
		}
	}
}

func TestLockstepRelay(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	srv := New(Config{Name: "test", PublicKey: pub})
	h := &lsRoom{}
	srv.DefineRoom("ls", 2, func() RoomHandler { return h })
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	url := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	a, b := dial(t, url, priv, "a"), dial(t, url, priv, "b")
	res := a.rpc("room.create", map[string]any{"kind": "ls"})
	code := res["r"].(map[string]any)["code"].(string)
	b.rpc("room.join", map[string]any{"id": code})
	a.send(map[string]any{"t": "msg", "e": "go", "d": nil})
	sa, sb := a.expect("evt", "ls.start"), b.expect("evt", "ls.start")
	if sa["d"].(map[string]any)["slot"].(float64) != 0 || sb["d"].(map[string]any)["slot"].(float64) != 1 {
		t.Fatal("slots")
	}
	if sa["d"].(map[string]any)["turnRate"].(float64) != 10 {
		t.Fatalf("turnRate %v", sa["d"].(map[string]any)["turnRate"])
	}
	a.c.Write(a.ctx, websocket.MessageBinary, append([]byte{wire.OpLSCmd}, "hi"...))
	b.c.Write(b.ctx, websocket.MessageBinary, append([]byte{wire.OpLSCmd}, "yo"...))
	var na, nb uint32
	ta := waitCmds(t, a, &na)
	tb := waitCmds(t, b, &nb)
	if ta.turn != tb.turn || len(ta.cmds) != len(tb.cmds) {
		t.Fatalf("clients saw different turns: %+v %+v", ta, tb)
	}
	got := map[int]string{}
	for _, c := range ta.cmds {
		got[c.Slot] = string(c.Data)
	}
	if len(ta.cmds) == 1 { // the other command may land one turn later
		for _, c := range waitCmds(t, a, &na).cmds {
			got[c.Slot] = string(c.Data)
		}
	}
	if got[0] != "hi" || got[1] != "yo" {
		t.Fatalf("relayed commands %v", got)
	}

	// Mismatched hashes for turn 4 are reported to everyone.
	hp := func(c *tclient, v uint32) {
		w := wire.NewWriter(9)
		w.U8(wire.OpLSHash)
		w.U32(4)
		w.U32(v)
		c.c.Write(c.ctx, websocket.MessageBinary, w.B)
	}
	for na < 6 { // make sure turn 4 is finalised
		<-a.bin
		na++
	}
	hp(a, 1)
	hp(b, 2)
	if d := a.expect("evt", "ls.desync"); d["d"].(map[string]any)["turn"].(float64) != 4 {
		t.Fatalf("desync %v", d)
	}

	// A late observer gets the log with both commands.
	o := dial(t, url, priv, "o")
	o.rpc("room.spectate", map[string]any{"id": code})
	st := o.expect("evt", "ls.start")["d"].(map[string]any)
	logB, _ := base64.StdEncoding.DecodeString(st["log"].(string))
	rd := wire.NewReader(logB)
	seen := map[string]bool{}
	turn := int64(-1)
	for rd.Remaining() > 0 {
		turn += int64(rd.VarU())
		n := int(rd.U8())
		for i := 0; i < n; i++ {
			rd.U8()
			seen[string(rd.Bytes(int(rd.VarU())))] = true
		}
	}
	if !seen["hi"] || !seen["yo"] || st["slot"].(float64) != -1 || st["logTurns"].(float64) <= float64(turn) {
		t.Fatalf("observer log %v %v", seen, st)
	}

	// b leaving injects a surrender (empty command) for slot 1.
	b.rpc("room.leave", nil)
	for {
		tr := waitCmds(t, a, &na)
		if len(tr.cmds) == 1 && tr.cmds[0].Slot == 1 && len(tr.cmds[0].Data) == 0 {
			break
		}
	}
}

type lsRejoinRoom struct{}

func (h *lsRejoinRoom) Init(r *Room) { r.SetTickRate(20) }
func (h *lsRejoinRoom) OnMessage(r *Room, p *Player, e string, d json.RawMessage) {
	if e == "go" {
		r.StartLockstep(LockstepConfig{TurnEvery: 2, Delay: 50 * time.Millisecond, RejoinWindow: time.Second,
			ResumeDelay: 200 * time.Millisecond, SyncTimeout: 2 * time.Second})
	}
}

// nextTurn returns the next LS_TURN a client receives within d, or false.
func nextTurn(c *tclient, d time.Duration) (lsTurn, bool) {
	deadline := time.After(d)
	for {
		select {
		case m := <-c.bin:
			if m[0] == wire.OpLSTurn {
				return readTurn(m[1:]), true
			}
		case <-deadline:
			return lsTurn{}, false
		}
	}
}

func TestLockstepRejoin(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	srv := New(Config{Name: "test", PublicKey: pub})
	srv.DefineRoom("ls", 2, func() RoomHandler { return &lsRejoinRoom{} })
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	url := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	a, b := dial(t, url, priv, "a"), dial(t, url, priv, "b")
	res := a.rpc("room.create", map[string]any{"kind": "ls"})
	room := res["r"].(map[string]any)
	b.rpc("room.join", map[string]any{"id": room["code"]})
	a.send(map[string]any{"t": "msg", "e": "go", "d": nil})
	a.expect("evt", "ls.start")
	b.expect("evt", "ls.start")
	var last uint32
	for i := 0; i < 5; i++ {
		tr, ok := nextTurn(a, 2*time.Second)
		if !ok {
			t.Fatal("no turns")
		}
		last = tr.turn
	}

	// b's connection drops: play pauses and no more turns are finalised.
	b.c.CloseNow()
	p := a.expect("evt", "ls.pause")["d"].(map[string]any)["waiting"].([]any)[0].(map[string]any)
	if p["slot"].(float64) != 1 || p["state"] != "dropped" {
		t.Fatalf("pause %v", p)
	}
	for {
		tr, ok := nextTurn(a, 300*time.Millisecond)
		if !ok {
			break
		}
		last = tr.turn // turns already in flight
	}

	// b reconnects: the welcome points at the room, rejoining gets slot 1 and the log.
	b2 := dial(t, url, priv, "b")
	if b2.welcome["rejoin"] != room["id"] {
		t.Fatalf("welcome %v", b2.welcome)
	}
	b2.rpc("room.join", map[string]any{"id": room["id"]})
	st := b2.expect("evt", "ls.start")["d"].(map[string]any)
	if st["slot"].(float64) != 1 || uint32(st["logTurns"].(float64)) != last+1 || st["pause"] == nil {
		t.Fatalf("rejoin start %v (last turn %d)", st, last)
	}
	if s := a.expect("evt", "ls.pause")["d"].(map[string]any)["waiting"].([]any)[0].(map[string]any)["state"]; s != "syncing" {
		t.Fatalf("state %v", s)
	}
	// Caught up: play resumes where it stopped.
	b2.send(map[string]any{"t": "msg", "e": "ls.ready", "d": nil})
	a.expect("evt", "ls.resume")
	tr, ok := nextTurn(a, 2*time.Second)
	if !ok || tr.turn != last+1 {
		t.Fatalf("resumed at turn %d (ok %v), want %d", tr.turn, ok, last+1)
	}
	b2.c.Write(b2.ctx, websocket.MessageBinary, append([]byte{wire.OpLSCmd}, "back"...))
	for {
		tr, ok := nextTurn(a, 2*time.Second)
		if !ok {
			t.Fatal("rejoined player's command never arrived")
		}
		if len(tr.cmds) == 1 && tr.cmds[0].Slot == 1 && string(tr.cmds[0].Data) == "back" {
			break
		}
	}

	// b drops again and doesn't come back: after the window the server surrenders for them.
	b2.c.CloseNow()
	a.expect("evt", "ls.pause")
	a.expect("evt", "ls.resume")
	for {
		tr, ok := nextTurn(a, 3*time.Second)
		if !ok {
			t.Fatal("no surrender")
		}
		if len(tr.cmds) == 1 && tr.cmds[0].Slot == 1 && len(tr.cmds[0].Data) == 0 {
			break
		}
	}
	if srv.rejoinRoom("b") != "" {
		t.Fatal("rejoin entry not cleared")
	}
}
