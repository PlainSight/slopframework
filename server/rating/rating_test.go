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
	ch, err := Record(db, []Entry{{ID: "a", Name: "A", Place: 1}, {ID: "b", Name: "B", Place: 2}, {ID: "", Name: "bot", Place: 3}})
	if err != nil {
		t.Fatal(err)
	}
	if ch[0].Delta <= 0 || ch[1].Delta >= ch[0].Delta || ch[2].ID != "" {
		t.Fatalf("changes %+v", ch)
	}
	Record(db, []Entry{{ID: "a", Name: "A", Place: 1}, {ID: "b", Name: "B", Place: 1}})
	lb, _ := Leaderboard(db, 10)
	if len(lb) != 2 || lb[0].ID != "a" || lb[0].Wins != 1 || lb[0].Draws != 1 || lb[1].Losses != 0 {
		t.Fatalf("leaderboard %+v", lb)
	}
	p, _ := Profile(db, "b")
	if p.Games != 2 || p.Draws != 1 || p.Wins != 0 || p.Losses != 0 {
		t.Fatalf("profile %+v", p)
	}
}

func TestTeams(t *testing.T) {
	db, err := store.Open(t.TempDir() + "/r.db")
	if err != nil {
		t.Fatal(err)
	}
	if err := Setup(db); err != nil {
		t.Fatal(err)
	}
	// 2v2: teammates share a place and are not rated against each other, so
	// equal players on the same team move by the same amount.
	ch, err := Record(db, []Entry{
		{ID: "a", Name: "A", Place: 1, Team: 1}, {ID: "b", Name: "B", Place: 2, Team: 2},
		{ID: "c", Name: "C", Place: 1, Team: 1}, {ID: "d", Name: "D", Place: 2, Team: 2},
	})
	if err != nil {
		t.Fatal(err)
	}
	if ch[0].Delta <= 0 || ch[0].Delta != ch[2].Delta || ch[1].Delta != -ch[0].Delta || ch[3].Delta != ch[1].Delta {
		t.Fatalf("changes %+v", ch)
	}
	p, _ := Profile(db, "c")
	if p.Wins != 1 || p.Draws != 0 {
		t.Fatalf("profile %+v", p)
	}
}
