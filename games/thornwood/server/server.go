// Package server is the Thornwood game server: 1v1, 2v2 and 3v3 MOBA rooms
// with a hero/team pick lobby (game.Lobby) and a lockstep command relay
// (game.StartLockstep). Bots fill the empty hero places inside the client
// simulation, so a 1v1 is really two players leading bot teams. The server
// never runs the simulation: it clocks turns, relays commands, keeps the turn
// log for observers, cross-checks state hashes, and records Glicko-2 team
// ratings (server/rating) once the players agree on the result.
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

// Timing: 20 room ticks per second, a turn every 2 ticks (10 turns/s); the
// client sim runs 20 ticks per second, i.e. 2 sim ticks per turn.
const (
	TickRate     = 20
	TurnEvery    = 2
	HashEvery    = 50 // turns (5 s)
	MaxMatch     = 75 * time.Minute
	ReportWait   = 15 * time.Second
	RejoinWindow = 60 * time.Second
	// Heroes is the number of playable heroes (picks are 0..Heroes-1, -1 = random).
	Heroes = 6
)

// New builds the Thornwood server. cfg.DB is required.
func New(cfg game.Config) (*game.Server, error) {
	if cfg.Name == "" {
		cfg.Name = "thornwood"
	}
	if cfg.DB == nil {
		return nil, errors.New("thornwood: DB required")
	}
	if err := rating.Setup(cfg.DB); err != nil {
		return nil, err
	}
	srv := game.New(cfg)
	db := cfg.DB
	for kind, n := range Kinds {
		size := n
		srv.DefineRoom(kind, size, func() game.RoomHandler { return &match{db: db, kind: kind, max: size} })
	}
	srv.HandleRPC("leaderboard", func(c *game.Call) (any, error) { return rating.Leaderboard(db, 20) })
	srv.HandleRPC("profile", func(c *game.Call) (any, error) { return rating.Profile(db, c.Session.PlayerID) })
	return srv, nil
}

// Kinds maps room kinds to their player capacity (two teams of half each).
var Kinds = map[string]int{"duel": 2, "team2": 4, "team3": 6}

// Result is published in ls.end and the room meta after a match.
type Result struct {
	Winner  int            `json:"winner"` // winning team, -1 for a draw
	Reason  string         `json:"reason"` // "destroyed", "surrender", "left", "timeout", "disputed"
	Minutes float64        `json:"minutes"`
	Players []ResultPlayer `json:"players"`
	Rated   bool           `json:"rated"`
}

// ResultPlayer is one player of a Result.
type ResultPlayer struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	Hero   int     `json:"hero"`
	Team   int     `json:"team"`
	Place  int     `json:"place,omitempty"`
	Rating float64 `json:"rating"`
	Delta  float64 `json:"delta"`
}

type meta struct {
	game.LobbyMeta
	Mode    string         `json:"mode"`
	Picks   map[string]int `json:"picks"` // player id -> hero (missing = random)
	Teams   map[string]int `json:"teams"` // player id -> team 0/1
	Result  *Result        `json:"result,omitempty"`
	Sides   []ResultPlayer `json:"sides,omitempty"`
	Desyncs int            `json:"desyncs,omitempty"`
}

type report struct {
	Winner int   `json:"winner"`
	Places []int `json:"places"`
}

func (a report) equal(b report) bool { return a.Winner == b.Winner && slices.Equal(a.Places, b.Places) }

type match struct {
	*game.Lobby
	db       *store.DB
	kind     string
	max      int
	meta     meta
	sides    []ResultPlayer
	started  time.Time
	reports  map[int]report
	reportAt time.Time
	quit     map[int]string
	running  bool
}

func (m *match) Init(r *game.Room) {
	r.SetTickRate(TickRate)
	m.meta.Picks = map[string]int{}
	m.meta.Teams = map[string]int{}
	m.meta.Mode = m.kind
	m.Lobby = game.NewLobby(game.LobbyConfig{
		MinPlayers:      2,
		MinHostStart:    1, // a private room's host may start against bots alone
		ReadyCountdown:  3 * time.Second,
		AutoCountdown:   20 * time.Second,
		ResultsDuration: 8 * time.Second,
		OnStart:         m.start,
	}, &m.meta.LobbyMeta)
	m.Lobby.Init(r)
	r.Meta = &m.meta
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

func (m *match) OnMessage(r *game.Room, p *game.Player, event string, data json.RawMessage) {
	if m.Lobby.Handle(r, p, event, data) {
		return
	}
	switch event {
	case "hero":
		if r.Phase != game.PhaseLobby || p.Spectator {
			return
		}
		var a struct{ Hero int }
		json.Unmarshal(data, &a)
		if a.Hero >= -1 && a.Hero < Heroes {
			m.meta.Picks[p.ID] = a.Hero
			r.Publish()
		}
	case "team":
		if r.Phase != game.PhaseLobby || p.Spectator {
			return
		}
		var a struct{ Team int }
		json.Unmarshal(data, &a)
		if (a.Team == 0 || a.Team == 1) && m.teamSize(r, a.Team) < m.max/2 {
			m.meta.Teams[p.ID] = a.Team
			r.Publish()
		}
	case "result":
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
	if a.Winner < -1 || a.Winner > 1 || len(a.Places) != len(m.sides) {
		return false
	}
	for i, pl := range a.Places {
		want := 1
		if a.Winner >= 0 && m.sides[i].Team != a.Winner {
			want = 2
		}
		if pl != want {
			return false
		}
	}
	return true
}

func (m *match) OnJoined(r *game.Room, p *game.Player) {
	if !p.Spectator {
		if _, ok := m.meta.Teams[p.ID]; !ok {
			t := 0
			if m.teamSize(r, 1) < m.teamSize(r, 0) {
				t = 1
			}
			m.meta.Teams[p.ID] = t
		}
		if _, ok := m.meta.Picks[p.ID]; !ok {
			m.meta.Picks[p.ID] = -1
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

// OnTurn notes players leaving (empty commands; the server injects one when a
// player drops for good). In the sim a bot takes over their hero; a team with
// no humans left loses.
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
	r.Server().Log().Warn("thornwood desync", "room", r.Code, "turn", turn, "hashes", hashes)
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

// reason: "surrender"/"left" when every losing player quit, otherwise "destroyed".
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
	if len(ps) < 1 || len(ps) > m.max {
		r.Phase, r.Open = game.PhaseLobby, true
		return
	}
	picks := make([]int, len(ps))
	teams := make([]int, len(ps))
	count := [2]int{}
	m.sides = nil
	for i, p := range ps {
		t := m.meta.Teams[p.ID]
		if count[t] >= m.max/2 {
			t = 1 - t
		}
		count[t]++
		m.meta.Teams[p.ID] = t
		teams[i] = t
		pk, ok := m.meta.Picks[p.ID]
		if !ok {
			pk = -1
		}
		picks[i] = pk
		m.sides = append(m.sides, ResultPlayer{ID: p.ID, Name: p.Name, Hero: pk, Team: t})
	}
	m.meta.Result, m.meta.Sides, m.meta.Desyncs = nil, m.sides, 0
	m.reports = nil
	m.quit = map[int]string{}
	m.running = true
	m.started = time.Now()
	r.StartLockstep(game.LockstepConfig{
		TurnEvery:    TurnEvery,
		Delay:        1500 * time.Millisecond,
		HashEvery:    HashEvery,
		RejoinWindow: RejoinWindow,
		Params:       map[string]any{"seed": rand.Uint32(), "picks": picks, "teams": teams, "mode": m.kind},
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
	// Rated when there is a winner, both teams have a human, and every player is a different person.
	distinct := map[string]bool{}
	var hasTeam [2]bool
	for _, s := range m.sides {
		distinct[s.ID] = true
		hasTeam[s.Team] = true
	}
	if a.Winner >= 0 && reason != "disputed" && hasTeam[0] && hasTeam[1] && len(distinct) == len(m.sides) && len(a.Places) == len(m.sides) {
		entries := make([]rating.Entry, len(m.sides))
		for i, s := range m.sides {
			entries[i] = rating.Entry{ID: s.ID, Name: s.Name, Place: a.Places[i], Team: s.Team + 1}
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
