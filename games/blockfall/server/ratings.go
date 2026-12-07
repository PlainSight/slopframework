package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"math"
	"time"

	"github.com/plainsight/slopframework/games/blockfall/sim"
	"github.com/plainsight/slopframework/server/store"
)

// --- Glicko-2 -------------------------------------------------------------------

const glickoScale = 173.7178
const glickoTau = 0.5

type rating struct{ R, RD, Vol float64 }

type outcome struct {
	opp   rating
	score float64 // 1 win, 0.5 draw, 0 loss
}

func gFn(phi float64) float64 { return 1 / math.Sqrt(1+3*phi*phi/(math.Pi*math.Pi)) }

// glicko2 updates r given the outcomes of one rating period.
func glicko2(r rating, games []outcome) rating {
	mu, phi := (r.R-1500)/glickoScale, r.RD/glickoScale
	if len(games) == 0 {
		phi = math.Min(math.Sqrt(phi*phi+r.Vol*r.Vol), 350/glickoScale)
		return rating{r.R, phi * glickoScale, r.Vol}
	}
	var vInv, deltaSum float64
	for _, g := range games {
		muj, phij := (g.opp.R-1500)/glickoScale, g.opp.RD/glickoScale
		gj := gFn(phij)
		e := 1 / (1 + math.Exp(-gj*(mu-muj)))
		vInv += gj * gj * e * (1 - e)
		deltaSum += gj * (g.score - e)
	}
	v := 1 / vInv
	delta := v * deltaSum
	a := math.Log(r.Vol * r.Vol)
	f := func(x float64) float64 {
		ex := math.Exp(x)
		return ex*(delta*delta-phi*phi-v-ex)/(2*math.Pow(phi*phi+v+ex, 2)) - (x-a)/(glickoTau*glickoTau)
	}
	A := a
	var B float64
	if delta*delta > phi*phi+v {
		B = math.Log(delta*delta - phi*phi - v)
	} else {
		k := 1.0
		for f(a-k*glickoTau) < 0 {
			k++
		}
		B = a - k*glickoTau
	}
	fA, fB := f(A), f(B)
	for i := 0; i < 100 && math.Abs(B-A) > 1e-6; i++ {
		C := A + (A-B)*fA/(fB-fA)
		fC := f(C)
		if fC*fB <= 0 {
			A, fA = B, fB
		} else {
			fA /= 2
		}
		B, fB = C, fC
	}
	vol := math.Exp(A / 2)
	phiStar := math.Sqrt(phi*phi + vol*vol)
	phiNew := 1 / math.Sqrt(1/(phiStar*phiStar)+1/v)
	muNew := mu + phiNew*phiNew*deltaSum
	return rating{muNew*glickoScale + 1500, phiNew * glickoScale, vol}
}

// --- persistence ------------------------------------------------------------------

func loadRating(tx *sql.Tx, id, name string) (rating, error) {
	if _, err := tx.Exec(`INSERT INTO players(id,name) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name`, id, name); err != nil {
		return rating{}, err
	}
	var r rating
	err := tx.QueryRow(`SELECT rating, rd, vol FROM players WHERE id=?`, id).Scan(&r.R, &r.RD, &r.Vol)
	return r, err
}

// recordMatch stores the match and updates ratings pairwise by placement.
// It fills Rating/Delta in results.
func recordMatch(db *store.DB, started time.Time, m *sim.Match, results []Result) error {
	return db.Tx(context.Background(), func(tx *sql.Tx) error {
		before := make([]rating, len(results))
		for i, res := range results {
			r, err := loadRating(tx, res.ID, res.Name)
			if err != nil {
				return err
			}
			before[i] = r
		}
		for i, res := range results {
			var games []outcome
			for j, o := range results {
				if i == j || o.ID == res.ID {
					continue
				}
				s := 0.5
				if res.Place < o.Place {
					s = 1
				} else if res.Place > o.Place {
					s = 0
				}
				games = append(games, outcome{before[j], s})
			}
			after := glicko2(before[i], games)
			results[i].Rating = math.Round(after.R)
			results[i].Delta = math.Round(after.R - before[i].R)
			win := 0
			if res.Place == 1 {
				win = 1
			}
			if _, err := tx.Exec(`UPDATE players SET rating=?, rd=?, vol=?, games=games+1, wins=wins+?,
				lines=lines+?, best_lines=MAX(best_lines, ?), updated=? WHERE id=?`,
				after.R, after.RD, after.Vol, win, res.Lines, res.Lines, time.Now().Unix(), res.ID); err != nil {
				return err
			}
		}
		js, _ := json.Marshal(results)
		_, err := tx.Exec(`INSERT INTO matches(started, ended, seed, frames, results) VALUES(?,?,?,?,?)`,
			started.Unix(), time.Now().Unix(), m.Seed, m.Frame, string(js))
		return err
	})
}

// LeaderRow is one leaderboard entry.
type LeaderRow struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	Rating float64 `json:"rating"`
	Games  int     `json:"games"`
	Wins   int     `json:"wins"`
}

func leaderboard(db *store.DB, limit int) ([]LeaderRow, error) {
	rows, err := db.SQL.Query(`SELECT id, name, rating, games, wins FROM players WHERE games > 0
		ORDER BY rating DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []LeaderRow{}
	for rows.Next() {
		var r LeaderRow
		if err := rows.Scan(&r.ID, &r.Name, &r.Rating, &r.Games, &r.Wins); err != nil {
			return nil, err
		}
		r.Rating = math.Round(r.Rating)
		out = append(out, r)
	}
	return out, rows.Err()
}

func profile(db *store.DB, id string) (map[string]any, error) {
	var name string
	var r float64
	var games, wins, lines, best int
	err := db.SQL.QueryRow(`SELECT name, rating, games, wins, lines, best_lines FROM players WHERE id=?`, id).
		Scan(&name, &r, &games, &wins, &lines, &best)
	if err == sql.ErrNoRows {
		return map[string]any{"rating": 1500, "games": 0, "wins": 0, "lines": 0, "bestLines": 0}, nil
	} else if err != nil {
		return nil, err
	}
	return map[string]any{"rating": math.Round(r), "games": games, "wins": wins, "lines": lines, "bestLines": best}, nil
}
