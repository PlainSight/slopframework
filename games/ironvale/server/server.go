// Package server is the Ironvale game server: 1v1 rooms with a race-pick
// lobby (game.Lobby) and a lockstep command relay (game.StartLockstep). The
// server never runs the RTS simulation: it clocks turns, relays commands,
// keeps the turn log for observers who join mid-match, cross-checks state
// hashes, and records Glicko-2 ratings (server/rating) once the players agree
// on the result.
package server

import (
	"encoding/json"
	"errors"
	"math/rand/v2"
	"time"

	"github.com/plainsight/slopframework/server/game"
	"github.com/plainsight/slopframework/server/rating"
	"github.com/plainsight/slopframework/server/store"
)

// Timing: 20 room ticks per second, a turn every 2 ticks (10 turns/s). The
// client sim runs 20 ticks per second, i.e. 2 sim ticks per turn.
const (
	TickRate  = 20
	TurnEvery = 2
	HashEvery = 50 // turns (5 s)
	// MaxMatch ends a match as a draw after this long.
	MaxMatch = 60 * time.Minute
	// ReportWait is how long the server waits for the other player to confirm
	// a reported result before accepting it.
	ReportWait = 15 * time.Second
)

// New builds the Ironvale server. cfg.DB is required.
func New(cfg game.Config) (*game.Server, error) {
	if cfg.Name == "" {
		cfg.Name = "ironvale"
	}
	if cfg.DB == nil {
		return nil, errors.New("ironvale: DB required")
	}
	if err := rating.Setup(cfg.DB); err != nil {
		return nil, err
	}
	srv := game.New(cfg)
	db := cfg.DB
	srv.DefineRoom("match", 2, func() game.RoomHandler { return &match{db: db} })
	srv.HandleRPC("leaderboard", func(c *game.Call) (any, error) { return rating.Leaderboard(db, 20) })
	srv.HandleRPC("profile", func(c *game.Call) (any, error) { return rating.Profile(db, c.Session.PlayerID) })
	return srv, nil
}

// Result is published in ls.end and the room meta after a match.
type Result struct {
	Winner  int            `json:"winner"` // slot, -1 for a draw
	Reason  string         `json:"reason"` // "destroyed", "surrender", "left", "timeout", "disputed"
	Minutes float64        `json:"minutes"`
	Players []ResultPlayer `json:"players"`
	Rated   bool           `json:"rated"`
}

// ResultPlayer is one side of a Result.
type ResultPlayer struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	Race   int     `json:"race"`
	Rating float64 `json:"rating"`
	Delta  float64 `json:"delta"`
}

type meta struct {
	game.LobbyMeta
	Picks   map[string]int `json:"picks"`
	Result  *Result        `json:"result,omitempty"`
	Sides   []ResultPlayer `json:"sides,omitempty"` // the running match, by slot
	Desyncs int            `json:"desyncs,omitempty"`
}

type match struct {
	*game.Lobby
	db       *store.DB
	meta     meta
	sides    []ResultPlayer
	started  time.Time
	reports  map[int]int // slot -> reported winner
	reportAt time.Time
	running  bool
}

func (m *match) Init(r *game.Room) {
	r.SetTickRate(TickRate)
	m.meta.Picks = map[string]int{}
	m.Lobby = game.NewLobby(game.LobbyConfig{
		MinPlayers:      2,
		ReadyCountdown:  3 * time.Second,
		AutoCountdown:   15 * time.Second,
		ResultsDuration: 8 * time.Second,
		OnStart:         m.start,
	}, &m.meta.LobbyMeta)
	m.Lobby.Init(r)
	r.Meta = &m.meta
}

func (m *match) OnMessage(r *game.Room, p *game.Player, event string, data json.RawMessage) {
	if m.Lobby.Handle(r, p, event, data) {
		return
	}
	switch event {
	case "race":
		if r.Phase != game.PhaseLobby || p.Spectator {
			return
		}
		var a struct{ Race int }
		json.Unmarshal(data, &a)
		if a.Race == 0 || a.Race == 1 {
			m.meta.Picks[p.ID] = a.Race
			r.Publish()
		}
	case "result":
		// A player's sim says the match is over: {winner: slot or -1}.
		slot := r.LockstepSlot(p)
		if !m.running || slot < 0 {
			return
		}
		var a struct{ Winner int }
		if json.Unmarshal(data, &a) != nil || a.Winner < -1 || a.Winner >= len(m.sides) {
			return
		}
		if m.reports == nil {
			m.reports = map[int]int{}
			m.reportAt = time.Now()
		}
		m.reports[slot] = a.Winner
		m.checkReports(r)
	}
}

func (m *match) OnLeave(r *game.Room, p *game.Player) {
	if r.Phase == game.PhaseLobby {
		delete(m.meta.Picks, p.ID)
	}
	m.Lobby.OnLeave(r, p)
}

// OnTurn sees surrenders (empty commands; the server injects one when a
// player leaves) and ends the match without waiting for reports.
func (m *match) OnTurn(r *game.Room, turn uint32, cmds []game.LockstepCmd) {
	if !m.running {
		return
	}
	for _, c := range cmds {
		if len(c.Data) != 0 || c.Slot >= len(m.sides) {
			continue
		}
		reason := "surrender"
		if r.PlayerByID(m.sides[c.Slot].ID) == nil {
			reason = "left"
		}
		m.finish(r, 1-c.Slot, reason)
		return
	}
}

func (m *match) OnDesync(r *game.Room, turn uint32, hashes map[int]uint32) {
	m.meta.Desyncs++
	r.Server().Log().Warn("ironvale desync", "room", r.Code, "turn", turn, "hashes", hashes)
	r.Publish()
}

func (m *match) OnTick(r *game.Room, tick uint64) {
	m.Lobby.OnTick(r, tick)
	if !m.running {
		return
	}
	if time.Since(m.started) > MaxMatch {
		m.finish(r, -1, "timeout")
		return
	}
	if m.reports != nil && time.Since(m.reportAt) > ReportWait {
		m.checkReports(r)
	}
}

// checkReports accepts a result once every remaining player reported the
// same winner, or after ReportWait with no contradicting report.
func (m *match) checkReports(r *game.Room) {
	first := -2
	for _, w := range m.reports {
		if first != -2 && w != first {
			m.finish(r, -1, "disputed")
			return
		}
		first = w
	}
	all := true
	for i, s := range m.sides {
		if _, ok := m.reports[i]; !ok && r.PlayerByID(s.ID) != nil {
			all = false
		}
	}
	if all || time.Since(m.reportAt) > ReportWait {
		m.finish(r, first, "destroyed")
	}
}

func (m *match) start(r *game.Room) {
	ps := r.Players()
	if len(ps) != 2 {
		r.Phase, r.Open = game.PhaseLobby, true
		return
	}
	races := make([]int, len(ps))
	m.sides = nil
	for i, p := range ps {
		races[i] = m.meta.Picks[p.ID]
		m.sides = append(m.sides, ResultPlayer{ID: p.ID, Name: p.Name, Race: races[i]})
	}
	m.meta.Result, m.meta.Sides, m.meta.Desyncs = nil, m.sides, 0
	m.reports = nil
	m.running = true
	m.started = time.Now()
	r.StartLockstep(game.LockstepConfig{
		TurnEvery: TurnEvery,
		Delay:     1500 * time.Millisecond,
		HashEvery: HashEvery,
		Params:    map[string]any{"seed": rand.Uint32(), "races": races},
	})
}

func (m *match) finish(r *game.Room, winner int, reason string) {
	if !m.running {
		return
	}
	m.running = false
	res := &Result{Winner: winner, Reason: reason, Minutes: time.Since(m.started).Minutes(), Players: m.sides}
	if winner >= 0 && reason != "disputed" && len(m.sides) == 2 && m.sides[0].ID != m.sides[1].ID {
		places := []int{2, 2}
		places[winner] = 1
		changes, err := rating.Record(m.db, []rating.Entry{
			{ID: m.sides[0].ID, Name: m.sides[0].Name, Place: places[0]},
			{ID: m.sides[1].ID, Name: m.sides[1].Name, Place: places[1]},
		})
		if err != nil {
			r.Server().Log().Error("record match", "err", err)
		} else {
			res.Rated = true
			for i := range changes {
				res.Players[i].Rating, res.Players[i].Delta = changes[i].Rating, changes[i].Delta
			}
		}
	}
	r.StopLockstep(res)
	m.meta.Result = res
	m.meta.Sides = nil
	m.Lobby.Finish(r)
}
