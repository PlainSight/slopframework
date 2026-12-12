// Package server is the Wildbound game server: co-op rooms for one to four
// tamers against the CPU Rivals, with a starter/difficulty lobby (game.Lobby)
// and a lockstep command relay (game.StartLockstep). Bot tamers (the four
// Rivals, and allies in empty places) think inside the client simulation, so
// the server never runs it: it clocks turns, relays commands, keeps the turn
// log for observers and rejoins, cross-checks state hashes, and publishes the
// result once the players agree on it.
package server

import (
	"encoding/json"
	"math/rand/v2"
	"time"

	"github.com/plainsight/slopframework/server/game"
)

// Timing: 20 room ticks per second, a turn every 2 ticks; the client sim runs
// 20 ticks per second, i.e. 2 sim ticks per turn.
const (
	TickRate     = 20
	TurnEvery    = 2
	HashEvery    = 50 // turns (5 s)
	MaxMatch     = 95 * time.Minute
	ReportWait   = 15 * time.Second
	RejoinWindow = 60 * time.Second
	// MaxPlayers is the number of tamers on the players' side.
	MaxPlayers = 4
	// Starters is the number of starter choices (0..Starters-1, -1 = random).
	Starters = 3
	// Looks is the number of tamer outfits a player may wear (4 templates × 4 palettes; -1 = default).
	Looks = 16
	// Difficulties is the number of Rival difficulty levels (0 relaxed, 1 normal, 2 hard).
	Difficulties = 3
)

// New builds the Wildbound server.
func New(cfg game.Config) (*game.Server, error) {
	if cfg.Name == "" {
		cfg.Name = "wildbound"
	}
	srv := game.New(cfg)
	srv.DefineRoom("coop", MaxPlayers, func() game.RoomHandler { return &match{} })
	return srv, nil
}

// Result is published in ls.end and the room meta after a match.
type Result struct {
	Winner     int      `json:"winner"` // 0 the players won, 1 the Rivals, -1 neither
	Reason     string   `json:"reason"` // "destroyed", "left", "timeout", "disputed"
	Minutes    float64  `json:"minutes"`
	Difficulty int      `json:"difficulty"`
	Players    []string `json:"players"`
}

type meta struct {
	game.LobbyMeta
	Picks      map[string]int `json:"picks"` // player id -> starter (missing = random)
	Looks      map[string]int `json:"looks"` // player id -> outfit (missing = default)
	Difficulty int            `json:"difficulty"`
	Result     *Result        `json:"result,omitempty"`
	Desyncs    int            `json:"desyncs,omitempty"`
}

type report struct {
	Winner int `json:"winner"`
}

type match struct {
	*game.Lobby
	meta     meta
	names    []string
	ids      []string
	started  time.Time
	reports  map[int]report
	reportAt time.Time
	running  bool
}

func (m *match) Init(r *game.Room) {
	r.SetTickRate(TickRate)
	m.meta.Picks = map[string]int{}
	m.meta.Looks = map[string]int{}
	m.meta.Difficulty = 1
	m.Lobby = game.NewLobby(game.LobbyConfig{
		MinPlayers:      1,
		MinHostStart:    1,
		ReadyCountdown:  3 * time.Second,
		AutoCountdown:   20 * time.Second,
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
	case "starter":
		if r.Phase != game.PhaseLobby || p.Spectator {
			return
		}
		var a struct{ Starter int }
		json.Unmarshal(data, &a)
		if a.Starter >= -1 && a.Starter < Starters {
			m.meta.Picks[p.ID] = a.Starter
			r.Publish()
		}
	case "look":
		if r.Phase != game.PhaseLobby || p.Spectator {
			return
		}
		var a struct{ Look int }
		json.Unmarshal(data, &a)
		if a.Look >= -1 && a.Look < Looks {
			m.meta.Looks[p.ID] = a.Look
			r.Publish()
		}
	case "difficulty":
		if r.Phase != game.PhaseLobby || p.Spectator || p.ID != m.meta.Host {
			return
		}
		var a struct{ Difficulty int }
		json.Unmarshal(data, &a)
		if a.Difficulty >= 0 && a.Difficulty < Difficulties {
			m.meta.Difficulty = a.Difficulty
			r.Publish()
		}
	case "result":
		slot := r.LockstepSlot(p)
		if !m.running || slot < 0 {
			return
		}
		var a report
		if json.Unmarshal(data, &a) != nil || a.Winner < -1 || a.Winner > 1 {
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

func (m *match) OnJoined(r *game.Room, p *game.Player) {
	if !p.Spectator {
		if _, ok := m.meta.Picks[p.ID]; !ok {
			m.meta.Picks[p.ID] = -1
		}
	}
	m.Lobby.OnJoined(r, p)
}

func (m *match) OnLeave(r *game.Room, p *game.Player) {
	if r.Phase == game.PhaseLobby {
		delete(m.meta.Picks, p.ID)
		delete(m.meta.Looks, p.ID)
	}
	m.Lobby.OnLeave(r, p)
}

// OnTurn: a player who leaves is replaced by a bot inside the sim; the match
// goes on while anyone is still connected.
func (m *match) OnTurn(r *game.Room, turn uint32, cmds []game.LockstepCmd) {}

func (m *match) OnDesync(r *game.Room, turn uint32, hashes map[int]uint32) {
	m.meta.Desyncs++
	r.Server().Log().Warn("wildbound desync", "room", r.Code, "turn", turn, "hashes", hashes)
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
		if first != nil && a != *first {
			m.finish(r, report{Winner: -1}, "disputed")
			return
		}
		first = &a
	}
	all := true
	for i, id := range m.ids {
		if _, ok := m.reports[i]; !ok && r.PlayerByID(id) != nil {
			all = false
		}
	}
	if all || time.Since(m.reportAt) > ReportWait {
		m.finish(r, *first, "destroyed")
	}
}

func (m *match) start(r *game.Room) {
	ps := r.Players()
	if len(ps) < 1 || len(ps) > MaxPlayers {
		r.Phase, r.Open = game.PhaseLobby, true
		return
	}
	starters, looks := make([]int, len(ps)), make([]int, len(ps))
	m.names, m.ids = nil, nil
	for i, p := range ps {
		pk, ok := m.meta.Picks[p.ID]
		if !ok {
			pk = -1
		}
		starters[i] = pk
		lk, ok := m.meta.Looks[p.ID]
		if !ok {
			lk = -1
		}
		looks[i] = lk
		m.names = append(m.names, p.Name)
		m.ids = append(m.ids, p.ID)
	}
	m.meta.Result, m.meta.Desyncs = nil, 0
	m.reports = nil
	m.running = true
	m.started = time.Now()
	r.StartLockstep(game.LockstepConfig{
		TurnEvery:    TurnEvery,
		Delay:        1500 * time.Millisecond,
		HashEvery:    HashEvery,
		RejoinWindow: RejoinWindow,
		// The client maps starter choices (0..2) to species itself.
		Params: map[string]any{"seed": rand.Uint32(), "starterPicks": starters, "looks": looks, "difficulty": m.meta.Difficulty},
	})
}

func (m *match) finish(r *game.Room, a report, reason string) {
	if !m.running {
		return
	}
	m.running = false
	res := &Result{Winner: a.Winner, Reason: reason, Minutes: time.Since(m.started).Minutes(), Difficulty: m.meta.Difficulty, Players: m.names}
	r.StopLockstep(res)
	m.meta.Result = res
	m.Lobby.Finish(r)
}
