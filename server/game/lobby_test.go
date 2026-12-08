package game

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/plainsight/slopframework/server/wire"
)

type lobbyRoom struct {
	*Lobby
	meta struct {
		LobbyMeta
		Extra string `json:"extra"`
	}
	frames int
}

func (l *lobbyRoom) Init(r *Room) {
	r.SetTickRate(60)
	l.Lobby = NewLobby(LobbyConfig{
		ReadyCountdown: 100 * time.Millisecond,
		OnStart: func(r *Room) {
			r.StartRollback(RollbackConfig{Delay: 30 * time.Millisecond, Spectators: true, HashEvery: 30, Hash: func() uint32 { return 7 }})
		},
	}, &l.meta.LobbyMeta)
	l.Lobby.Init(r)
	l.meta.Extra = "x"
	r.Meta = &l.meta
}

func (l *lobbyRoom) OnFrame(r *Room, f uint32, in []uint32) { l.frames++ }

// decodeHistory mirrors codec.js decodeInputHistory.
func decodeHistory(b []byte, n int) [][]uint32 {
	rd := wire.NewReader(b)
	var out [][]uint32
	for rd.Remaining() > 0 && rd.Err() == nil {
		run := int(rd.VarU())
		row := make([]uint32, n)
		for i := range row {
			row[i] = uint32(rd.VarU())
		}
		for k := 0; k < run; k++ {
			out = append(out, row)
		}
	}
	return out
}

func TestEncodeInputHistoryRoundTrip(t *testing.T) {
	h := []uint32{1, 2, 1, 2, 1, 2, 3, 2, 0, 0, 0, 0, 5, wire.InputForfeit}
	got := decodeHistory(EncodeInputHistory(h, 2), 2)
	if len(got) != 7 {
		t.Fatalf("frames %d", len(got))
	}
	for f, row := range got {
		if row[0] != h[f*2] || row[1] != h[f*2+1] {
			t.Fatalf("frame %d: %v", f, row)
		}
	}
}

func TestLobbyFlowAndSpectatorHistory(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	srv := New(Config{Name: "test", PublicKey: pub})
	srv.DefineRoom("l", 2, func() RoomHandler { return &lobbyRoom{} })
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	url := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"

	a := dial(t, url, priv, "a")
	b := dial(t, url, priv, "b")
	res := a.rpc("room.create", map[string]any{"kind": "l", "private": true})
	info := res["r"].(map[string]any)
	code := info["code"].(string)
	meta := info["meta"].(map[string]any)
	if meta["host"] != "a" || meta["extra"] != "x" {
		t.Fatalf("meta %v", meta)
	}
	if r := b.rpc("room.join", map[string]any{"id": code}); r["ok"] == false {
		t.Fatalf("join: %v", r)
	}
	a.send(map[string]any{"t": "msg", "e": "ready", "d": map[string]any{"ready": true}})
	b.send(map[string]any{"t": "msg", "e": "ready", "d": map[string]any{"ready": true}})
	a.expect("evt", "rb.start")
	b.expect("evt", "rb.start")

	// Third client joins as a player: refused while playing.
	c := dial(t, url, priv, "c")
	if r := c.rpc("room.join", map[string]any{"id": code}); r["ok"] != false {
		t.Fatalf("join during match should fail: %v", r)
	}
	// Let ~30 frames pass with a few inputs, then spectate.
	w := wire.NewWriter(64)
	w.U8(wire.OpRBInput)
	w.U32(0)
	w.U8(20)
	for i := 0; i < 20; i++ {
		w.U32(uint32(i / 5))
	}
	a.c.Write(a.ctx, websocket.MessageBinary, w.B)
	time.Sleep(600 * time.Millisecond)
	if r := c.rpc("room.spectate", map[string]any{"id": code}); r["ok"] == false {
		t.Fatalf("spectate: %v", r)
	}
	st := c.expect("evt", "rb.start")["d"].(map[string]any)
	if st["slot"].(float64) != -1 {
		t.Fatalf("spectator slot %v", st["slot"])
	}
	raw, err := base64.StdEncoding.DecodeString(st["history"].(string))
	if err != nil {
		t.Fatal(err)
	}
	hist := decodeHistory(raw, 2)
	if len(hist) < 20 || len(hist) != int(st["historyFrames"].(float64)) {
		t.Fatalf("history frames %d (reported %v)", len(hist), st["historyFrames"])
	}
	for f := 0; f < 20; f++ {
		if hist[f][0] != uint32(f/5) {
			t.Fatalf("history frame %d: %v", f, hist[f])
		}
	}
	// The spectator then receives the live stream, continuing the history.
	for {
		m := <-c.bin
		if m[0] == wire.OpRBFrame {
			if f := wire.NewReader(m[1:]).U32(); int(f) < len(hist) {
				continue
			} else if int(f) != len(hist) && int(f) > len(hist)+5 {
				t.Fatalf("stream gap: history %d, first live frame %d", len(hist), f)
			}
			break
		}
	}
}
