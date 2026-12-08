package sim

import (
	"encoding/json"
	"flag"
	"math"
	"os"
	"testing"
)

var update = flag.Bool("update", false, "rewrite testdata/vectors.json")

func TestTrackDoesNotOverlap(t *testing.T) {
	tr := DefaultTrack()
	for i := 0; i < tr.N; i++ {
		for j := i + 1; j < tr.N; j++ {
			gap := j - i
			if gap > tr.N/2 {
				gap = tr.N - gap
			}
			if gap < 24 { // hairpins: the inner walls of a tight bend meet (Locate only searches -4..+8)
				continue
			}
			d := math.Hypot(tr.X[i]-tr.X[j], tr.Z[i]-tr.Z[j])
			if d < 2*tr.Edge {
				t.Fatalf("segments %d and %d are %.1f m apart", i, j, d)
			}
		}
	}
	t.Logf("track: %d segments, %.0f m", tr.N, tr.Total)
}

func TestBotFinishesRace(t *testing.T) {
	tr := DefaultTrack()
	for _, skill := range []float64{0.2, 0.9} {
		k := tr.Grid(0)
		b := &Bot{Skill: skill}
		frames := 0
		for !k.Done && frames < 60*60*5 {
			Step(&k, b.Input(&k, tr, true), tr, true)
			frames++
		}
		if !k.Done {
			t.Fatalf("skill %.1f: bot did not finish (lap %d seg %d)", skill, k.Lap, k.Seg)
		}
		t.Logf("skill %.1f: 3 laps in %.1fs", skill, float64(frames)/60)
	}
}

func TestDriftGivesBoost(t *testing.T) {
	tr := DefaultTrack()
	k := tr.Grid(0)
	for i := 0; i < 120; i++ {
		Step(&k, InGas, tr, true)
	}
	Step(&k, InGas|InRight|InDrift, tr, true)
	if k.Drift != 1 {
		t.Fatal("drift did not start")
	}
	// Counter-steer to keep the drift gentle and off the walls.
	for i := 0; i < MiniTurbo1+5; i++ {
		Step(&k, InGas|InLeft|InDrift, tr, true)
	}
	Step(&k, InGas, tr, true)
	if k.BoostT == 0 {
		t.Fatal("no mini-turbo after drifting")
	}
}

type vecStep struct {
	In uint32     `json:"in"`
	S  [8]float64 `json:"s"` // x, z, vx, vz, hx, hz, seg, lap
}

// Scripted inputs (deterministic) exercising steering, drift, brakes, walls and items.
func script(i int) uint32 {
	var in uint32 = InGas
	switch (i / 50) % 7 {
	case 1:
		in |= InLeft
	case 2:
		in |= InRight | InDrift
	case 3:
		in = InBrake | InLeft
	case 4:
		in |= InRight
	case 5:
		in |= InItem
	}
	return in
}

func TestVectors(t *testing.T) {
	tr := DefaultTrack()
	k := tr.Grid(1)
	b := &Bot{Skill: 0.8, Aim: 2}
	var steps []vecStep
	for i := 0; i < 1500; i++ {
		in := b.Input(&k, tr, true)
		if i%300 > 220 {
			in = script(i)
		}
		if i%500 == 0 {
			k.Item = ItemTurbo
		}
		Step(&k, in, tr, true)
		steps = append(steps, vecStep{In: in, S: [8]float64{k.X, k.Z, k.VX, k.VZ, k.HX, k.HZ, float64(k.Seg), float64(k.Lap)}})
	}
	path := "testdata/vectors.json"
	if *update {
		b, _ := json.Marshal(map[string]any{"slot": 1, "turboEvery": 500, "steps": steps})
		if err := os.WriteFile(path, b, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Skip("no vectors; run with -update")
	}
	var want struct{ Steps []vecStep }
	if err := json.Unmarshal(data, &want); err != nil {
		t.Fatal(err)
	}
	for i := range steps {
		for j := 0; j < 8; j++ {
			if math.Abs(steps[i].S[j]-want.Steps[i].S[j]) > 1e-6 {
				t.Fatalf("step %d field %d: %v != %v", i, j, steps[i].S[j], want.Steps[i].S[j])
			}
		}
	}
}

// TestBotsLeaveTheGridForwards is a regression test: sitting still through
// the countdown used to trip the bots' stuck detector, so they reversed off
// the line when the race started.
func TestBotsLeaveTheGridForwards(t *testing.T) {
	tr := DefaultTrack()
	for slot := 0; slot < 6; slot++ {
		k := tr.Grid(slot)
		b := &Bot{Skill: 0.5}
		for i := 0; i < 3*60; i++ { // countdown
			Step(&k, b.Input(&k, tr, false), tr, false)
		}
		start := k.Progress(tr)
		for i := 0; i < 60; i++ {
			in := b.Input(&k, tr, true)
			if in&InBrake != 0 {
				t.Fatalf("slot %d: bot braked/reversed %d ticks after the start", slot, i)
			}
			Step(&k, in, tr, true)
		}
		if got := k.Progress(tr) - start; got <= 0 {
			t.Fatalf("slot %d: no forward progress after 1s (%.2f)", slot, got)
		}
	}
}
