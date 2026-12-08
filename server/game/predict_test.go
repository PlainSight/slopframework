package game

import (
	"crypto/ed25519"
	"crypto/rand"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/plainsight/slopframework/server/wire"
)

func inputPacket(first uint32, ins ...uint32) []byte {
	w := wire.NewWriter(16)
	w.U32(first)
	w.U8(uint8(len(ins)))
	for _, in := range ins {
		w.VarU(uint64(in))
	}
	return w.B
}

func TestInputQueue(t *testing.T) {
	r := &Room{}
	r.EnableInputQueue(InputConfig{Buffer: 2, Max: 6})
	p := &Player{}

	if _, ok := r.NextInput(p); ok {
		t.Fatal("input before any arrived")
	}
	r.iq.receive(p, inputPacket(10, 100)) // values are seq+90
	if _, ok := r.NextInput(p); ok {
		t.Fatal("started before the buffer filled")
	}
	// Redundant resend of 10 plus 11: the buffer is full, start at 10.
	r.iq.receive(p, inputPacket(10, 100, 101))
	for i, want := range []uint32{100, 101} {
		in, ok := r.NextInput(p)
		if !ok || in != want {
			t.Fatalf("tick %d: got %d %v want %d", i, in, ok, want)
		}
	}
	if r.InputAck(p) != 11 {
		t.Fatalf("ack %d", r.InputAck(p))
	}
	// Starved: repeat the last input, ack unchanged.
	if in, ok := r.NextInput(p); ok || in != 101 || r.InputAck(p) != 11 {
		t.Fatalf("starve: %d %v ack %d", in, ok, r.InputAck(p))
	}
	// Old inputs are ignored; a lost packet is covered by redundancy.
	r.iq.receive(p, inputPacket(9, 99, 100, 101, 102, 103))
	if in, _ := r.NextInput(p); in != 102 {
		t.Fatalf("got %d want 102", in)
	}
	// A burst far ahead is skipped down to the buffer size.
	// Inputs carry value seq+90 here; seq 13 (103) is queued, 14..21 arrive.
	r.iq.receive(p, inputPacket(14, 104, 105, 106, 107, 108, 109, 110, 111))
	in, _ := r.NextInput(p)
	if in != 109 || r.InputAck(p) != 19 {
		t.Fatalf("after burst got %d ack %d, want 109 ack 19", in, r.InputAck(p))
	}
	st := r.InputStats(p)
	if st.Applied != 4 || st.Starved != 1 || st.Skipped != 6 {
		t.Fatalf("stats %+v", st)
	}
}

// predictRoom applies queued inputs and snapshots the last one applied.
type predictRoom struct{ last uint32 }

func (h *predictRoom) Init(r *Room) {
	r.SetTickRate(60)
	r.EnableInputQueue(InputConfig{Buffer: 1})
	r.EnableStateSync(2, false, func() []byte {
		w := wire.NewWriter(4)
		w.U32(h.last)
		return w.B
	})
}

func (h *predictRoom) OnTick(r *Room, tick uint64) {
	for _, p := range r.Players() {
		if in, ok := r.NextInput(p); ok {
			h.last = in
		}
	}
}

func TestInputQueueOverNetwork(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	srv := New(Config{Name: "test", PublicKey: pub})
	srv.DefineRoom("p", 2, func() RoomHandler { return &predictRoom{} })
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	a := dial(t, "ws"+strings.TrimPrefix(ts.URL, "http")+"/ws", priv, "a")
	a.rpc("room.quick", map[string]string{"kind": "p"})

	// Stream inputs 1..20 (value = seq*10), three per packet like the client.
	for seq := uint32(1); seq <= 20; seq++ {
		first := uint32(1)
		if seq > 3 {
			first = seq - 2
		}
		var ins []uint32
		for s := first; s <= seq; s++ {
			ins = append(ins, s*10)
		}
		pkt := append([]byte{wire.OpInput}, inputPacket(first, ins...)...)
		a.c.Write(a.ctx, websocket.MessageBinary, pkt)
	}
	// Expect an ack followed by a snapshot whose state is the acked input.
	deadline := time.After(5 * time.Second)
	var ack uint32
	for {
		select {
		case m := <-a.bin:
			switch m[0] {
			case wire.OpInputAck:
				ack = wire.NewReader(m[1:]).U32()
			case wire.OpSnapshot:
				rd := wire.NewReader(m[1:])
				rd.U32() // room tick
				last := rd.U32()
				if ack > 0 && last != ack*10 {
					t.Fatalf("snapshot state %d does not match ack %d", last, ack)
				}
				if ack == 20 {
					return
				}
			}
		case <-deadline:
			t.Fatalf("inputs not applied over the network (last ack %d)", ack)
		}
	}
}
