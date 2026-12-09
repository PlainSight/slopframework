// Package server is the Ironvale game server: 1v1, 2v2 and free-for-all rooms
// with a race (and team) pick lobby (game.Lobby) and a lockstep command relay
// (game.StartLockstep). The
// server never runs the RTS simulation: it clocks turns, relays commands,
// keeps the turn log for observers who join mid-match, cross-checks state
// hashes, and records Glicko-2 ratings (server/rating) once the players agree
// on the result.
package server

import (
	"encoding/json"
	"errors"
	"math/rand/v2"
	"slices"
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
	// RejoinWindow is how long a match pauses for a player whose connection
	// drops before the server surrenders for them.
	RejoinWindow = 60 * time.Second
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
	srv.DefineRoom("match", 2, func() game.RoomHandler { return &match{db: db, mode: Duel} })
	srv.DefineRoom("team", 4, func() game.RoomHandler { return &match{db: db, mode: Team} })
	srv.DefineRoom("ffa", 4, func() game.RoomHandler { return &match{db: db, mode: FFA} })
	srv.HandleRPC("leaderboard", func(c *game.Call) (any, error) { return rating.Leaderboard(db, 20) })
	srv.HandleRPC("profile", func(c *game.Call) (any, error) { return rating.Profile(db, c.Session.PlayerID) })
	return srv, nil
}

// Mode is the kind of match a room plays.
type Mode string

const (
	Duel Mode = "1v1" // two players
	Team Mode = "2v2" // four players in two teams
	FFA  Mode = "ffa" // three or four players, each on their own
)

// Result is published in ls.end and the room meta after a match.
type Result struct {
	Winner  int            `json:"winner"` // winning team (in 1v1 and FFA, the winner's slot), -1 for a draw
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
	Team   int     `json:"team"`
	Place  int     `json:"place,omitempty"` // 1 = best; teammates share a place
	Rating float64 `json:"rating"`
	Delta  float64 `json:"delta"`
}

type meta struct {
	game.LobbyMeta
	Mode    Mode           `json:"mode"`
	Picks   map[string]int `json:"picks"`
	Teams   map[string]int `json:"teams,omitempty"` // 2v2: player id -> team 0/1
	Result  *Result        `json:"result,omitempty"`
	Sides   []ResultPlayer `json:"sides,omitempty"` // the running match, by slot
	Desyncs int            `json:"desyncs,omitempty"`
}

// report is what a player's sim says about the end of the match.
type report struct {
	Winner int   `json:"winner"` // team, -1 for a draw
	Places []int `json:"places"` // by slot
}

func (a report) equal(b report) bool { return a.Winner == b.Winner && slices.Equal(a.Places, b.Places) }

type match struct {
	*game.Lobby
	db       *store.DB
	mode     Mode
	meta     meta
	sides    []ResultPlayer
	started  time.Time
	reports  map[int]report // slot -> report
	reportAt time.Time
	quit     map[int]string // slot -> "surrender" or "left"
	running  bool
}

// size is the number of players a match needs to start.
func (m *match) size() (min, max int) {
	switch m.mode {
	case Team:
		return 4, 4
	case FFA:
		return 3, 4
	}
	return 2, 2
}

func (m *match) Init(r *game.Room) {
	r.SetTickRate(TickRate)
	m.meta.Picks = map[string]int{}
	m.meta.Mode = m.mode
	if m.mode == Team {
		m.meta.Teams = map[string]int{}
	}
	min, _ := m.size()
	m.Lobby = game.NewLobby(game.LobbyConfig{
		// FFA starts with three or four players.
		MinPlayers:      min,
		MinHostStart:    min,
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
	case "team":
		if r.Phase != game.PhaseLobby || p.Spectator || m.mode != Team {
			return
		}
		var a struct{ Team int }
		json.Unmarshal(data, &a)
		if (a.Team == 0 || a.Team == 1) && m.teamSize(r, a.Team) < 2 {
			m.meta.Teams[p.ID] = a.Team
			r.Publish()
		}
	case "result":
		// A player's sim says the match is over: {winner: team or -1, places: [by slot]}.
		slot := r.LockstepSlot(p)
		if !m.running || slot < 0 {
			return
		}
		var a report
		if json.Unmarshal(data, &a) != nil || !m.validReport(a) {
			return
		}
		if m.reports == nil {
			m.reports = map[int]report{}
			m.reportAt = time.Now()
		}
		m.reports[slot] = a
		m.checkReports(r)
	}
}

func (m *match) validReport(a report) bool {
	if a.Winner < -1 || len(a.Places) != len(m.sides) {
		return false
	}
	if a.Winner >= 0 && !slices.ContainsFunc(m.sides, func(s ResultPlayer) bool { return s.Team == a.Winner }) {
		return false
	}
	for _, pl := range a.Places {
		if pl < 1 || pl > len(m.sides) {
			return false
		}
	}
	return true
}

func (m *match) teamSize(r *game.Room, team int) int {
	n := 0
	for _, p := range r.Players() {
		if t, ok := m.meta.Teams[p.ID]; ok && t == team {
			n++
		}
	}
	return n
}

func (m *match) OnJoined(r *game.Room, p *game.Player) {
	if m.mode == Team && !p.Spectator {
		if _, ok := m.meta.Teams[p.ID]; !ok {
			t := 0
			if m.teamSize(r, 1) < m.teamSize(r, 0) {
				t = 1
			}
			m.meta.Teams[p.ID] = t
		}
	}
	m.Lobby.OnJoined(r, p)
}

func (m *match) OnLeave(r *game.Room, p *game.Player) {
	if r.Phase == game.PhaseLobby {
		delete(m.meta.Picks, p.ID)
		delete(m.meta.Teams, p.ID)
	}
	m.Lobby.OnLeave(r, p)
}

// OnTurn notes surrenders (empty commands; the server injects one when a
// player leaves) for the result's reason. Every client's sim processes them
// too and reports the result.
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
		if _, ok := m.quit[c.Slot]; !ok {
			m.quit[c.Slot] = reason
		}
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
		m.finish(r, report{Winner: -1}, "timeout")
		return
	}
	if m.reports != nil && time.Since(m.reportAt) > ReportWait {
		m.checkReports(r)
	}
}

// checkReports accepts a result once every remaining player reported the
// same one, or after ReportWait with no contradicting report.
func (m *match) checkReports(r *game.Room) {
	var first *report
	for _, a := range m.reports {
		if first != nil && !a.equal(*first) {
			m.finish(r, report{Winner: -1}, "disputed")
			return
		}
		first = &a
	}
	all := true
	for i, s := range m.sides {
		if _, ok := m.reports[i]; !ok && r.PlayerByID(s.ID) != nil {
			all = false
		}
	}
	if all || time.Since(m.reportAt) > ReportWait {
		m.finish(r, *first, m.reason(*first))
	}
}

// reason: "surrender" (or "left") when every loser quit, otherwise "destroyed".
func (m *match) reason(a report) string {
	if a.Winner < 0 {
		return "destroyed"
	}
	why := ""
	for i, s := range m.sides {
		if s.Team == a.Winner {
			continue
		}
		q, ok := m.quit[i]
		if !ok {
			return "destroyed"
		}
		if why != "left" {
			why = q
		}
	}
	if why == "" {
		return "destroyed"
	}
	return why
}

func (m *match) start(r *game.Room) {
	ps := r.Players()
	min, max := m.size()
	if len(ps) < min || len(ps) > max {
		r.Phase, r.Open = game.PhaseLobby, true
		return
	}
	races := make([]int, len(ps))
	teams := make([]int, len(ps))
	if m.mode == Team {
		// Keep the picks where possible; move players off a full team.
		count := [2]int{}
		for i, p := range ps {
			t := m.meta.Teams[p.ID]
			if count[t] >= 2 {
				t = 1 - t
			}
			count[t]++
			teams[i] = t
			m.meta.Teams[p.ID] = t
		}
	}
	m.sides = nil
	for i, p := range ps {
		races[i] = m.meta.Picks[p.ID]
		if m.mode != Team {
			teams[i] = i
		}
		m.sides = append(m.sides, ResultPlayer{ID: p.ID, Name: p.Name, Race: races[i], Team: teams[i]})
	}
	m.meta.Result, m.meta.Sides, m.meta.Desyncs = nil, m.sides, 0
	m.reports = nil
	m.quit = map[int]string{}
	m.running = true
	m.started = time.Now()
	r.StartLockstep(game.LockstepConfig{
		TurnEvery: TurnEvery,
		Delay:     1500 * time.Millisecond,
		HashEvery: HashEvery,
		// A dropped player has a minute to reconnect; the match pauses meanwhile.
		RejoinWindow: RejoinWindow,
		Params:    map[string]any{"seed": rand.Uint32(), "races": races, "teams": teams, "mode": m.mode},
	})
}

func (m *match) finish(r *game.Room, a report, reason string) {
	if !m.running {
		return
	}
	m.running = false
	res := &Result{Winner: a.Winner, Reason: reason, Minutes: time.Since(m.started).Minutes(), Players: m.sides}
	if len(a.Places) == len(m.sides) {
		for i := range res.Players {
			res.Players[i].Place = a.Places[i]
		}
	}
	// Rated when there is a winner and every side is a different person.
	distinct := map[string]bool{}
	for _, s := range m.sides {
		distinct[s.ID] = true
	}
	if a.Winner >= 0 && reason != "disputed" && len(distinct) == len(m.sides) && len(a.Places) == len(m.sides) {
		entries := make([]rating.Entry, len(m.sides))
		for i, s := range m.sides {
			entries[i] = rating.Entry{ID: s.ID, Name: s.Name, Place: a.Places[i]}
			if m.mode == Team {
				entries[i].Team = s.Team + 1
			}
		}
		changes, err := rating.Record(m.db, entries)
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
