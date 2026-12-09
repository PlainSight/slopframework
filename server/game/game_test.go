package game

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/plainsight/slopframework/server/auth"
	"github.com/plainsight/slopframework/server/wire"
)

type testRoom struct {
	mu     sync.Mutex
	frames [][]uint32
}

func (t *testRoom) Init(r *Room) {
	r.SetTickRate(60)
	r.EnableRelay()
	r.HandleRPC("echo", func(c *Call) (any, error) { return c.Player.Name, nil })
}

func (t *testRoom) OnMessage(r *Room, p *Player, e string, d json.RawMessage) {
	if e == "go" {
		r.StartRollback(RollbackConfig{Delay: 50 * time.Millisecond, HashEvery: 10, Hash: func() uint32 { return 42 }})
	}
}

func (t *testRoom) OnFrame(r *Room, f uint32, in []uint32) {
	t.mu.Lock()
	t.frames = append(t.frames, append([]uint32(nil), in...))
	t.mu.Unlock()
}

type tclient struct {
	welcome map[string]any
	t    *testing.T
	c    *websocket.Conn
	ctx  context.Context
	text chan map[string]any
	bin  chan []byte
	id   int
	// events skipped while an rpc waited for its reply; expect checks them first
	stash []map[string]any
}

func dial(t *testing.T, url string, priv ed25519.PrivateKey, sub string) *tclient {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	c, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	tok, _ := auth.Sign(priv, auth.Claims{Sub: sub, Name: "N" + sub, Aud: "test", Exp: time.Now().Add(time.Minute).Unix()})
	tc := &tclient{t: t, c: c, ctx: ctx, text: make(chan map[string]any, 100), bin: make(chan []byte, 1000)}
	go func() {
		for {
			typ, data, err := c.Read(ctx)
			if err != nil {
				return
			}
			if typ == websocket.MessageBinary {
				tc.bin <- data
			} else {
				var m map[string]any
				json.Unmarshal(data, &m)
				tc.text <- m
			}
		}
	}()
	tc.send(map[string]any{"t": "hello", "token": tok, "v": 1})
	tc.welcome = tc.expect("welcome", "")
	return tc
}

func (c *tclient) send(v any) {
	b, _ := json.Marshal(v)
	c.c.Write(c.ctx, websocket.MessageText, b)
}

func (c *tclient) expect(t, e string) map[string]any {
	match := func(m map[string]any) bool { return (t == "" || m["t"] == t) && (e == "" || m["e"] == e) }
	for i, m := range c.stash {
		if match(m) {
			c.stash = append(c.stash[:i], c.stash[i+1:]...)
			return m
		}
	}
	for {
		select {
		case m := <-c.text:
			if (t == "" || m["t"] == t) && (e == "" || m["e"] == e) {
				return m
			}
		case <-c.ctx.Done():
			c.t.Fatalf("timeout waiting for %s %s", t, e)
		}
	}
}

func (c *tclient) rpc(m string, a any) map[string]any {
	c.id++
	c.send(map[string]any{"t": "rpc", "id": c.id, "m": m, "a": a})
	for {
		select {
		case m := <-c.text:
			if m["t"] == "res" && int(m["id"].(float64)) == c.id {
				return m
			}
			c.stash = append(c.stash, m)
		case <-c.ctx.Done():
			c.t.Fatalf("timeout waiting for rpc %s", m)
		}
	}
}

func TestRoomsRPCRelayRollback(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	srv := New(Config{Name: "test", PublicKey: pub})
	room := &testRoom{}
	srv.DefineRoom("t", 4, func() RoomHandler { return room })
	srv.HandleRPC("add", func(c *Call) (any, error) {
		var a struct{ A, B int }
		c.Bind(&a)
		return a.A + a.B, nil
	})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	url := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"

	a := dial(t, url, priv, "a")
	b := dial(t, url, priv, "b")

	if r := a.rpc("add", map[string]int{"A": 2, "B": 3}); r["r"].(float64) != 5 {
		t.Fatalf("add: %v", r)
	}
	if r := a.rpc("nope", nil); r["ok"] != false {
		t.Fatalf("unknown rpc: %v", r)
	}
	ra := a.rpc("room.quick", map[string]string{"kind": "t"})
	rb := b.rpc("room.quick", map[string]string{"kind": "t"})
	idA := ra["r"].(map[string]any)["id"]
	if idA != rb["r"].(map[string]any)["id"] {
		t.Fatal("quick match did not put both players in one room")
	}
	if r := b.rpc("echo", nil); r["r"] != "Nb" {
		t.Fatalf("room rpc: %v", r)
	}

	// Relay: a -> b
	a.c.Write(a.ctx, websocket.MessageBinary, []byte{wire.OpRelay, 9, 8})
	for {
		m := <-b.bin
		if m[0] == wire.OpRelay {
			if m[1] != 0 || m[2] != 9 || m[3] != 8 {
				t.Fatalf("relay payload %v", m)
			}
			break
		}
	}

	a.send(map[string]any{"t": "msg", "e": "go"})
	start := a.expect("evt", "rb.start")
	b.expect("evt", "rb.start")
	slotA := int(start["d"].(map[string]any)["slot"].(float64))

	// a sends input 7 for frames 0..19 (well ahead).
	w := wire.NewWriter(100)
	w.U8(wire.OpRBInput)
	w.U32(0)
	w.U8(20)
	for i := 0; i < 20; i++ {
		w.U32(7)
	}
	a.c.Write(a.ctx, websocket.MessageBinary, w.B)

	gotHash := false
	for f := 0; f < 15; {
		m := <-a.bin
		switch m[0] {
		case wire.OpRBFrame:
			r := wire.NewReader(m[1:])
			frame := r.U32()
			slack := r.I16()
			n := int(r.U8())
			in := make([]uint32, n)
			for i := range in {
				in[i] = r.U32()
			}
			if int(frame) != f {
				t.Fatalf("frame %d, want %d", frame, f)
			}
			if in[slotA] != 7 || in[1-slotA] != 0 {
				t.Fatalf("frame %d inputs %v", frame, in)
			}
			if int(slack) != 19-f {
				t.Fatalf("slack %d at frame %d", slack, f)
			}
			f++
		case wire.OpRBHash:
			gotHash = true
		}
	}
	if !gotHash {
		t.Fatal("no RB_HASH received")
	}

	// b leaves -> its slot is forfeited.
	b.rpc("room.leave", nil)
	time.Sleep(100 * time.Millisecond)
	room.mu.Lock()
	last := room.frames[len(room.frames)-1]
	room.mu.Unlock()
	if last[1-slotA]&wire.InputForfeit == 0 {
		t.Fatalf("forfeit bit missing: %v", last)
	}
}

func TestBadToken(t *testing.T) {
	pub, _, _ := ed25519.GenerateKey(rand.Reader)
	_, other, _ := ed25519.GenerateKey(rand.Reader)
	srv := New(Config{Name: "test", PublicKey: pub})
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(ts.URL, "http")+"/ws", nil)
	if err != nil {
		t.Fatal(err)
	}
	tok, _ := auth.Sign(other, auth.Claims{Sub: "x", Aud: "test", Exp: time.Now().Add(time.Minute).Unix()})
	b, _ := json.Marshal(map[string]any{"t": "hello", "token": tok})
	c.Write(ctx, websocket.MessageText, b)
	_, data, _ := c.Read(ctx)
	if !strings.Contains(string(data), "auth") {
		t.Fatalf("expected auth error, got %s", data)
	}
	if _, _, err := c.Read(ctx); websocket.CloseStatus(err) != 4001 {
		t.Fatalf("expected close 4001, got %v", err)
	}
}
