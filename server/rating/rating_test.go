package rating

import (
	"math"
	"testing"

	"github.com/plainsight/slopframework/server/store"
)

// Example from Glickman's Glicko-2 paper.
func TestGlickmanExample(t *testing.T) {
	r := Update(Rating{1500, 200, 0.06}, []Outcome{
		{Rating{1400, 30, 0.06}, 1},
		{Rating{1550, 100, 0.06}, 0},
		{Rating{1700, 300, 0.06}, 0},
	})
	if math.Abs(r.R-1464.06) > 0.1 || math.Abs(r.RD-151.52) > 0.1 || math.Abs(r.Vol-0.05999) > 0.0001 {
		t.Fatalf("got %+v", r)
	}
}

func TestStore(t *testing.T) {
	db, err := store.Open(t.TempDir() + "/r.db")
	if err != nil {
		t.Fatal(err)
	}
	if err := Setup(db); err != nil {
		t.Fatal(err)
	}
	ch, err := Record(db, []Entry{{"a", "A", 1}, {"b", "B", 2}, {"", "bot", 3}})
	if err != nil {
		t.Fatal(err)
	}
	if ch[0].Delta <= 0 || ch[1].Delta >= ch[0].Delta || ch[2].ID != "" {
		t.Fatalf("changes %+v", ch)
	}
	Record(db, []Entry{{"a", "A", 1}, {"b", "B", 1}})
	lb, _ := Leaderboard(db, 10)
	if len(lb) != 2 || lb[0].ID != "a" || lb[0].Wins != 1 || lb[0].Draws != 1 || lb[1].Losses != 0 {
		t.Fatalf("leaderboard %+v", lb)
	}
	p, _ := Profile(db, "b")
	if p.Games != 2 || p.Draws != 1 || p.Wins != 0 || p.Losses != 0 {
		t.Fatalf("profile %+v", p)
	}
}
