package rating

import (
	"context"
	"database/sql"
	"math"
	"time"

	"github.com/plainsight/slopframework/server/store"
)

// Ready-made ratings table for game servers: call Setup once, Record after
// each match, and serve Leaderboard / Profile from RPCs. It lives in the
// game's own database next to the game's tables.

const schema = `CREATE TABLE IF NOT EXISTS ratings (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	rating REAL NOT NULL DEFAULT 1500,
	rd REAL NOT NULL DEFAULT 350,
	vol REAL NOT NULL DEFAULT 0.06,
	games INTEGER NOT NULL DEFAULT 0,
	wins INTEGER NOT NULL DEFAULT 0,
	losses INTEGER NOT NULL DEFAULT 0,
	draws INTEGER NOT NULL DEFAULT 0,
	updated INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS ratings_rating ON ratings(rating DESC);`

// Setup creates the ratings table if needed.
func Setup(db *store.DB) error {
	_, err := db.SQL.Exec(schema)
	return err
}

// Entry is one participant of a finished match. Place 1 is best; equal places draw.
type Entry struct {
	ID    string
	Name  string
	Place int
	// Team, when non-zero, marks teammates: entries with the same Team are
	// not rated against each other (they share the team's placing).
	Team int
}

// Change is the outcome of Record for one participant.
type Change struct {
	ID     string  `json:"id"`
	Rating float64 `json:"rating"`
	Delta  float64 `json:"delta"`
}

// Record updates ratings pairwise by placement in one transaction and
// returns the new ratings. Entries with an empty ID (bots) are rated against
// but not stored.
func Record(db *store.DB, entries []Entry) ([]Change, error) {
	out := make([]Change, len(entries))
	err := db.Tx(context.Background(), func(tx *sql.Tx) error {
		before := make([]Rating, len(entries))
		for i, e := range entries {
			before[i] = Default
			if e.ID == "" {
				continue
			}
			if _, err := tx.Exec(`INSERT INTO ratings(id,name) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name`, e.ID, e.Name); err != nil {
				return err
			}
			if err := tx.QueryRow(`SELECT rating, rd, vol FROM ratings WHERE id=?`, e.ID).Scan(&before[i].R, &before[i].RD, &before[i].Vol); err != nil {
				return err
			}
		}
		for i, e := range entries {
			var games []Outcome
			win, loss, draw := 0, 0, 0
			for j, o := range entries {
				if i == j || (o.ID == e.ID && e.ID != "") || (e.Team != 0 && o.Team == e.Team) {
					continue
				}
				s := 0.5
				if e.Place < o.Place {
					s = 1
				} else if e.Place > o.Place {
					s = 0
				}
				games = append(games, Outcome{Opp: before[j], Score: s})
			}
			best, worst := true, true
			for j, o := range entries {
				if j != i && o.Place < e.Place {
					best = false
				}
				if j != i && o.Place > e.Place {
					worst = false
				}
			}
			switch {
			case best && !worst:
				win = 1
			case worst && !best:
				loss = 1
			case best && worst:
				draw = 1
			}
			after := Update(before[i], games)
			out[i] = Change{ID: e.ID, Rating: math.Round(after.R), Delta: math.Round(after.R - before[i].R)}
			if e.ID == "" {
				continue
			}
			if _, err := tx.Exec(`UPDATE ratings SET rating=?, rd=?, vol=?, games=games+1, wins=wins+?, losses=losses+?, draws=draws+?, updated=? WHERE id=?`,
				after.R, after.RD, after.Vol, win, loss, draw, time.Now().Unix(), e.ID); err != nil {
				return err
			}
		}
		return nil
	})
	return out, err
}

// Row is a leaderboard / profile entry.
type Row struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	Rating float64 `json:"rating"`
	Games  int     `json:"games"`
	Wins   int     `json:"wins"`
	Losses int     `json:"losses"`
	Draws  int     `json:"draws"`
}

// Leaderboard returns the top players by rating.
func Leaderboard(db *store.DB, limit int) ([]Row, error) {
	rows, err := db.SQL.Query(`SELECT id, name, rating, games, wins, losses, draws FROM ratings WHERE games > 0 ORDER BY rating DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Row{}
	for rows.Next() {
		var r Row
		if err := rows.Scan(&r.ID, &r.Name, &r.Rating, &r.Games, &r.Wins, &r.Losses, &r.Draws); err != nil {
			return nil, err
		}
		r.Rating = math.Round(r.Rating)
		out = append(out, r)
	}
	return out, rows.Err()
}

// Profile returns one player's row (defaults if they have not played).
func Profile(db *store.DB, id string) (Row, error) {
	r := Row{ID: id, Rating: Default.R}
	err := db.SQL.QueryRow(`SELECT name, rating, games, wins, losses, draws FROM ratings WHERE id=?`, id).
		Scan(&r.Name, &r.Rating, &r.Games, &r.Wins, &r.Losses, &r.Draws)
	if err == sql.ErrNoRows {
		return r, nil
	}
	r.Rating = math.Round(r.Rating)
	return r, err
}
