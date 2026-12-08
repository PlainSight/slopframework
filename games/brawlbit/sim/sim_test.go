package sim

import (
	"encoding/json"
	"flag"
	"os"
	"testing"
)

var update = flag.Bool("update", false, "rewrite testdata/vectors.json")

type rng struct{ s uint32 }

// next is mulberry32 (mirrored in the JS test bot).
func (r *rng) next() uint32 {
	r.s += 0x6d2b79f5
	t := r.s
	t = (t ^ (t >> 15)) * (t | 1)
	t ^= t + (t^(t>>7))*(t|61)
	return t ^ (t >> 14)
}

// bot is a simple scripted player that exercises movement, blocking, normals,
// specials (via motion inputs) and jumps.
type bot struct {
	r     rng
	queue []uint32
	hold  uint32
	holdT int
}

func dirs(facing int, seq ...int) []uint32 {
	var out []uint32
	for _, d := range seq {
		var in uint32
		h := (d - 1) % 3 // 0 back, 1 neutral, 2 forward (numpad relative)
		v := (d - 1) / 3 // 0 down, 1 mid, 2 up
		if h == 0 {
			in |= dirBit(-facing)
		} else if h == 2 {
			in |= dirBit(facing)
		}
		if v == 0 {
			in |= InDown
		} else if v == 2 {
			in |= InUp
		}
		out = append(out, in)
	}
	return out
}

func dirBit(d int) uint32 {
	if d > 0 {
		return InRight
	}
	return InLeft
}

func (b *bot) input(m *Match, i int) uint32 {
	if len(b.queue) > 0 {
		v := b.queue[0]
		b.queue = b.queue[1:]
		return v
	}
	if b.holdT > 0 {
		b.holdT--
		return b.hold
	}
	f, o := &m.F[i], &m.F[1-i]
	dist := abs(o.X-f.X) / FX
	roll := int(b.r.next() % 100)
	fw, bk := dirBit(f.Facing), dirBit(-f.Facing)
	switch {
	case o.Move >= 0 && dist < 70 && roll < 45:
		b.hold, b.holdT = bk, 10
		if roll < 15 {
			b.hold |= InDown
		}
	case o.State == StAir && dist < 60 && f.chargedD() && roll < 70:
		return InUp | InHeavy
	case f.chargedB() && Chars[f.Char].SpecialIn == InChargeBF && roll < 50:
		return fw | InLight
	case roll < 6:
		// Build a charge: crouch (down) or hold down-back.
		b.hold, b.holdT = InDown, ChargeTime+4
		if roll < 3 {
			b.hold |= bk
		}
	case dist > 120 && roll < 30:
		b.queue = append(b.special(f), fw|InLight)
	case dist > 50:
		b.hold, b.holdT = fw, 6+int(b.r.next()%14)
		if roll < 12 {
			b.hold |= InUp
		}
	case roll < 20:
		return InLight
	case roll < 35:
		return InHeavy
	case roll < 45:
		return InDown | InLight
	case roll < 52:
		return InDown | InHeavy
	case roll < 60:
		b.queue = append(b.special(f), fw|InHeavy)
	case roll < 66:
		b.hold, b.holdT = InUp|fw, 4
		b.queue = []uint32{0, 0, 0, 0, 0, 0, 0, 0, InHeavy}
	case roll < 80:
		b.hold, b.holdT = bk, 8
	default:
		b.hold, b.holdT = 0, 4
	}
	return b.hold
}

// special returns the direction lead-in for the fighter's special (the button
// frame is appended by the caller). Charge specials use a held back.
func (b *bot) special(f *Fighter) []uint32 {
	switch Chars[f.Char].SpecialIn {
	case InHCF:
		return dirs(f.Facing, 4, 1, 2, 3, 6)
	case InChargeBF:
		out := make([]uint32, ChargeTime+2)
		for k := range out {
			out[k] = dirBit(-f.Facing)
		}
		return out
	}
	return dirs(f.Facing, 2, 3, 6)
}

type vector struct {
	Name   string      `json:"name"`
	Chars  [2]int      `json:"chars"`
	Inputs [][2]uint32 `json:"inputs"`
	Hashes []uint32    `json:"hashes"` // after every 30th frame and the last
	Final  uint32      `json:"final"`
	Winner int         `json:"winner"`
	Frames int         `json:"frames"`
}

func play(name string, c0, c1 int, seed uint32, forfeitAt int) (vector, *Match, map[string]int) {
	m := New(c0, c1)
	bots := [2]*bot{{r: rng{seed}}, {r: rng{seed * 7919}}}
	v := vector{Name: name, Chars: [2]int{c0, c1}}
	seen := map[string]int{}
	for frame := 0; frame < 20000 && !m.Over(); frame++ {
		var in [2]uint32
		for i := 0; i < 2; i++ {
			in[i] = bots[i].input(m, i)
		}
		if forfeitAt > 0 && frame >= forfeitAt {
			in[1] |= InForfeit
		}
		m.Step(in[:])
		v.Inputs = append(v.Inputs, in)
		for i := 0; i < 2; i++ {
			if mv := m.F[i].Move; mv >= 0 {
				seen["move"+itoa(mv)]++
			}
			seen["state"+itoa(m.F[i].State)]++
		}
		if m.Events&1 != 0 {
			seen["hit"]++
		}
		if m.Events&2 != 0 {
			seen["block"]++
		}
		if len(v.Inputs)%30 == 0 {
			v.Hashes = append(v.Hashes, m.Hash())
		}
	}
	v.Final, v.Winner, v.Frames = m.Hash(), m.Winner, m.Frame
	return v, m, seen
}

func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }

func TestScenarios(t *testing.T) {
	cases := []struct {
		name      string
		c0, c1    int
		seed      uint32
		forfeitAt int
	}{
		{"rook-vs-vex", 0, 1, 11, 0},
		{"mallet-vs-rook", 2, 0, 23, 0},
		{"vex-vs-mallet-forfeit", 1, 2, 37, 1500},
	}
	var vectors []vector
	total := map[string]int{}
	for _, c := range cases {
		v, m, seen := play(c.name, c.c0, c.c1, c.seed, c.forfeitAt)
		if !m.Over() {
			t.Fatalf("%s: match did not finish in %d frames", c.name, m.Frame)
		}
		if c.forfeitAt > 0 && m.Winner != 0 {
			t.Fatalf("%s: forfeit should give player 0 the win, got %d", c.name, m.Winner)
		}
		// Determinism: replaying the inputs gives the same hash.
		r := New(c.c0, c.c1)
		for _, in := range v.Inputs {
			r.Step(in[:])
		}
		if r.Hash() != v.Final {
			t.Fatalf("%s: replay hash differs", c.name)
		}
		for k, n := range seen {
			total[k] += n
		}
		t.Logf("%s: %d frames, winner %d, rounds %d, wins %v, hits %d, blocks %d", c.name, m.Frame, m.Winner, m.Round, m.Wins, seen["hit"], seen["block"])
		vectors = append(vectors, v)
	}
	for mv := 0; mv < NumMoves; mv++ {
		if total["move"+itoa(mv)] == 0 {
			t.Errorf("move %d never used by the bots", mv)
		}
	}
	for _, st := range []int{StWalk, StCrouch, StAir, StAttack, StHit, StBlock, StKnock, StDown, StGetUp, StKO, StWin} {
		if total["state"+itoa(st)] == 0 {
			t.Errorf("state %d never reached", st)
		}
	}
	if *update {
		b, _ := json.Marshal(vectors)
		os.MkdirAll("testdata", 0o755)
		if err := os.WriteFile("testdata/vectors.json", b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestRoundAndMatchFlow(t *testing.T) {
	m := New(0, 0)
	if m.Phase != PhIntro || m.Round != 1 {
		t.Fatal("should start in round 1 intro")
	}
	idle := []uint32{0, 0}
	for m.Phase == PhIntro {
		m.Step(idle)
	}
	// Time out round 1 with equal health: draw, no wins.
	for m.Phase == PhFight {
		m.Step(idle)
	}
	if m.RoundWin != 2 || m.Wins != [2]int{0, 0} {
		t.Fatalf("time-out draw: roundWin %d wins %v", m.RoundWin, m.Wins)
	}
	for m.Round == 1 {
		m.Step(idle)
	}
	if m.F[0].Health != Chars[0].Health || m.F[0].X != 200*FX {
		t.Fatal("round 2 should reset fighters")
	}
}

func TestBlockAndCombo(t *testing.T) {
	m := New(0, 0)
	for m.Phase == PhIntro {
		m.Step([]uint32{0, 0})
	}
	// Walk together.
	for abs(m.F[1].X-m.F[0].X) > 40*FX {
		m.Step([]uint32{InRight, InLeft})
	}
	// P1 holds back (right, away from P0) and blocks a standing jab.
	m.Step([]uint32{InLight, InRight})
	for i := 0; i < 8; i++ {
		m.Step([]uint32{0, InRight})
	}
	if m.F[1].Health != Chars[0].Health {
		t.Fatalf("blocked jab should not damage: %d", m.F[1].Health)
	}
	// Low attack beats standing block.
	for m.F[0].Move >= 0 || m.F[1].State == StBlock {
		m.Step([]uint32{0, InRight})
	}
	for abs(m.F[1].X-m.F[0].X) > 34*FX {
		m.Step([]uint32{InRight, InLeft})
	}
	m.Step([]uint32{InDown | InLight, InRight})
	for i := 0; i < 10; i++ {
		m.Step([]uint32{InDown, InRight})
	}
	if m.F[1].Health >= Chars[0].Health {
		t.Fatal("low jab should hit a standing blocker")
	}
}

// TestSpecialInputs checks each special's input: down-up charge uppercut for
// everyone, QCF (Rook), back-forward charge (Vex), half circle (Mallet), and
// that the old 6-2-3 motion no longer uppercuts.
func TestSpecialInputs(t *testing.T) {
	ready := func(c int) *Match {
		m := New(c, 0)
		for m.Phase == PhIntro {
			m.Step([]uint32{0, 0})
		}
		return m
	}
	run := func(m *Match, seq []uint32) int {
		for _, in := range seq {
			m.Step([]uint32{in, 0})
		}
		return m.F[0].Move
	}
	hold := func(in uint32, n int) []uint32 {
		out := make([]uint32, n)
		for k := range out {
			out[k] = in
		}
		return out
	}
	// P0 faces right: forward = InRight, back = InLeft.
	cases := []struct {
		name string
		char int
		seq  []uint32
		want int
	}{
		{"rise charge", 0, append(hold(InDown, ChargeTime), InUp|InHeavy), MvRise},
		{"rise charge, button late", 2, append(hold(InDown, ChargeTime), InUp, InUp, InUp|InLight), MvRise},
		{"rise charge, grace", 1, append(hold(InDown, ChargeTime), 0, 0, 0, InUp|InLight), MvRise},
		{"rise short charge jumps", 0, append(hold(InDown, ChargeTime-10), InUp|InHeavy), -2},
		{"no dp", 0, append(dirs(1, 6, 2, 3), InDown|InRight|InHeavy), MvCrH},
		{"rook qcf", 0, append(dirs(1, 2, 3), InRight|InLight), MvSpark},
		{"vex charge", 1, append(hold(InLeft, ChargeTime), InRight|InLight), MvDash},
		{"vex short charge", 1, append(hold(InLeft, ChargeTime-5), InRight|InLight), MvStL},
		{"mallet hcf", 2, append(dirs(1, 4, 1, 2, 3), InRight|InHeavy), MvQuake},
		{"mallet hcf no diagonals", 2, append(dirs(1, 4, 4, 2, 2), InRight|InHeavy), MvQuake},
		{"mallet qcf is not enough", 2, append(dirs(1, 2, 3), InRight|InHeavy), MvStH},
	}
	for _, c := range cases {
		m := ready(c.char)
		got := run(m, c.seq)
		if c.want == -2 {
			if got == MvRise {
				t.Errorf("%s: should not uppercut", c.name)
			}
			continue
		}
		if got != c.want {
			t.Errorf("%s: move %d, want %d", c.name, got, c.want)
		}
	}
}
