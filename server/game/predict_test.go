package game

import (
	"testing"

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
