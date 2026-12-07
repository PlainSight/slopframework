package sim

import (
	"encoding/json"
	"flag"
	"math/rand"
	"os"
	"testing"
)

var update = flag.Bool("update", false, "rewrite testdata/vectors.json")

// Vector is one recorded scenario replayed by the JS tests (client/test).
type Vector struct {
	Name    string     `json:"name"`
	Seed    uint32     `json:"seed"`
	Players int        `json:"players"`
	Inputs  [][]uint32 `json:"inputs"` // [frame][slot]
	Hashes  []uint32   `json:"hashes"` // hash after every frame
	Final   struct {
		Frame  int   `json:"frame"`
		Over   bool  `json:"over"`
		Winner int   `json:"winner"`
		Lines  []int `json:"lines"`
		Sent   []int `json:"sent"`
	} `json:"final"`
}

// evalPlacement scores dropping (t, r) at column x on b's board.
func evalPlacement(b *Board, t, r, x int) (float64, bool) {
	if !b.fits(t, r, x, b.Y) {
		return 0, false
	}
	y := b.Y
	for b.fits(t, r, x, y+1) {
		y++
	}
	cells := b.Cells
	s := &Shapes[t][r]
	for i := 0; i < 4; i++ {
		cells[(y+s[i*2+1])*W+x+s[i*2]] = 1
	}
	lines := 0
	for yy := 0; yy < H; yy++ {
		full := true
		for xx := 0; xx < W; xx++ {
			if cells[yy*W+xx] == 0 {
				full = false
			}
		}
		if full {
			lines++
		}
	}
	heights := [W]int{}
	holes := 0
	for xx := 0; xx < W; xx++ {
		seen := false
		for yy := 0; yy < H; yy++ {
			if cells[yy*W+xx] != 0 {
				if !seen {
					heights[xx] = H - yy
					seen = true
				}
			} else if seen {
				holes++
			}
		}
	}
	agg, bump := 0, 0
	for xx := 0; xx < W; xx++ {
		agg += heights[xx]
		if xx > 0 {
			d := heights[xx] - heights[xx-1]
			if d < 0 {
				d = -d
			}
			bump += d
		}
	}
	return -0.51*float64(agg) + 0.76*float64(lines) - 0.36*float64(holes) - 0.18*float64(bump), true
}

// planFor returns an input plan placing the current piece somewhere sensible.
func planFor(b *Board, rng *rand.Rand) []uint32 {
	plan := []uint32{}
	if rng.Intn(12) == 0 && !b.HoldUsed {
		return []uint32{InHold, 0}
	}
	bestR, bestX, best := 0, b.X, -1e9
	for r := 0; r < 4; r++ {
		for x := -2; x < W; x++ {
			sc, ok := evalPlacement(b, b.Type, r, x)
			if !ok {
				continue
			}
			sc += rng.Float64() * 0.3
			if sc > best {
				best, bestR, bestX = sc, r, x
			}
		}
	}
	if rng.Intn(30) == 0 { // a mistake now and then
		bestX = rng.Intn(W - 2)
	}
	if bestR == 3 {
		plan = append(plan, InCCW, 0)
	} else {
		for i := 0; i < bestR; i++ {
			plan = append(plan, InCW, 0)
		}
	}
	dx := bestX - b.X
	dir := InRight
	if dx < 0 {
		dir, dx = InLeft, -dx
	}
	if dx >= 4 && rng.Intn(2) == 0 {
		for i := 0; i < DAS+ARR*dx+2; i++ { // DAS to the wall-ish
			plan = append(plan, dir)
		}
		plan = append(plan, 0)
	} else {
		for i := 0; i < dx; i++ {
			plan = append(plan, dir, 0)
		}
	}
	if rng.Intn(6) == 0 {
		for i := 0; i < 6; i++ {
			plan = append(plan, InSoft)
		}
	}
	plan = append(plan, InHard, 0)
	for i := rng.Intn(8); i > 0; i-- {
		plan = append(plan, 0)
	}
	return plan
}

func run(name string, seed uint32, players, frames, forfeitAt int) Vector {
	rng := rand.New(rand.NewSource(int64(seed)))
	v := Vector{Name: name, Seed: seed, Players: players}
	m := New(players, seed)
	plans := make([][]uint32, players)
	for f := 0; f < frames && !m.Over; f++ {
		row := make([]uint32, players)
		for p := 0; p < players; p++ {
			if m.Frame >= ReadyFrames && len(plans[p]) == 0 && m.Players[p].Alive {
				plans[p] = planFor(m.Players[p], rng)
			}
			if len(plans[p]) > 0 {
				row[p] = plans[p][0]
				plans[p] = plans[p][1:]
			}
			if forfeitAt >= 0 && p == players-1 && f >= forfeitAt {
				row[p] = InForfeit
			}
		}
		v.Inputs = append(v.Inputs, row)
		m.Step(row)
		v.Hashes = append(v.Hashes, m.Hash())
	}
	v.Final.Frame, v.Final.Over, v.Final.Winner = m.Frame, m.Over, m.Winner
	for _, b := range m.Players {
		v.Final.Lines = append(v.Final.Lines, b.Lines)
		v.Final.Sent = append(v.Final.Sent, b.Sent)
	}
	return v
}

func scenarios() []Vector {
	return []Vector{
		run("solo", 12345, 1, 6000, -1),
		run("duel", 777, 2, 9000, -1),
		run("four-way-forfeit", 0xC0FFEE, 4, 9000, 2500),
	}
}

func TestVectors(t *testing.T) {
	vs := scenarios()
	path := "testdata/vectors.json"
	if *update {
		os.MkdirAll("testdata", 0o755)
		b, _ := json.Marshal(vs)
		if err := os.WriteFile(path, b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%v (run with -update)", err)
	}
	var want []Vector
	if err := json.Unmarshal(b, &want); err != nil {
		t.Fatal(err)
	}
	for i, v := range vs {
		for f := range v.Hashes {
			if v.Hashes[f] != want[i].Hashes[f] {
				t.Fatalf("%s: hash mismatch at frame %d", v.Name, f)
			}
		}
	}
}

func TestScenariosAreInteresting(t *testing.T) {
	for _, v := range scenarios() {
		total := 0
		for _, l := range v.Final.Lines {
			total += l
		}
		t.Logf("%s: frame=%d over=%v winner=%d lines=%v sent=%v", v.Name, v.Final.Frame, v.Final.Over, v.Final.Winner, v.Final.Lines, v.Final.Sent)
	}
}

func TestRotationTables(t *testing.T) {
	// T rotation R should be the known shape.
	want := [8]int{2, 1, 1, 0, 1, 1, 1, 2}
	if Shapes[PT][1] != want {
		t.Fatalf("T R = %v", Shapes[PT][1])
	}
}

func TestLineClearAndGarbage(t *testing.T) {
	m := New(2, 1)
	b := m.Players[0]
	// Fill bottom row except columns 3..6 and drop an I flat into it.
	for x := 0; x < W; x++ {
		if x < 3 || x > 6 {
			b.Cells[(H-1)*W+x] = Garbage
		}
	}
	b.Type, b.Rot, b.X, b.Y = PI, 0, 3, 3
	m.Frame = ReadyFrames
	m.Step([]uint32{InHard, 0})
	if b.Lines != 1 {
		t.Fatalf("lines = %d", b.Lines)
	}
	for x := 0; x < W; x++ {
		if b.Cells[(H-1)*W+x] != 0 {
			t.Fatalf("row not cleared")
		}
	}
}
