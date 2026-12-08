// Package server is the Brawlbit game server: 1v1 rooms with a character
// pick lobby (game.Lobby), server-clocked rollback with the authoritative
// sim stepped here, spectators simulating from the streamed inputs, and
// Glicko-2 ratings (server/rating).
package server

import (
	"encoding/json"
	"errors"
	"time"

	"github.com/plainsight/slopframework/games/brawlbit/sim"
	"github.com/plainsight/slopframework/server/game"
	"github.com/plainsight/slopframework/server/rating"
	"github.com/plainsight/slopframework/server/store"
)

// TickRate is the simulation rate (frames per second).
const TickRate = 60

// New builds the Brawlbit server. cfg.DB is required.
func New(cfg game.Config) (*game.Server, error) {
	if cfg.Name == "" {
		cfg.Name = "brawlbit"
	}
	if cfg.DB == nil {
		return nil, errors.New("brawlbit: DB required")
	}
	if err := rating.Setup(cfg.DB); err != nil {
		return nil, err
	}
	srv := game.New(cfg)
	db := cfg.DB
	srv.DefineRoom("duel", 2, func() game.RoomHandler { return &duel{db: db} })
	srv.HandleRPC("leaderboard", func(c *game.Call) (any, error) { return rating.Leaderboard(db, 20) })
	srv.HandleRPC("profile", func(c *game.Call) (any, error) { return rating.Profile(db, c.Session.PlayerID) })
	return srv, nil
}

// Result is published in rb.end and the room meta after a match.
type Result struct {
	Winner  int            `json:"winner"` // slot, or 2 for a draw
	Wins    [2]int         `json:"wins"`
	Players []ResultPlayer `json:"players"`
	Rated   bool           `json:"rated"`
}

// ResultPlayer is one side of a Result.
type ResultPlayer struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	Char   int     `json:"char"`
	Rating float64 `json:"rating"`
	Delta  float64 `json:"delta"`
}

type meta struct {
	game.LobbyMeta
	Picks    map[string]int `json:"picks"`
	Result   *Result        `json:"result,omitempty"`
	Fighters []ResultPlayer `json:"fighters,omitempty"` // the running match, by slot
}

type duel struct {
	*game.Lobby
	db        *store.DB
	meta      meta
	match     *sim.Match
	fighters  []ResultPlayer
	abandoned bool
}

func (d *duel) Init(r *game.Room) {
	r.SetTickRate(TickRate)
	d.meta.Picks = map[string]int{}
	d.Lobby = game.NewLobby(game.LobbyConfig{
		MinPlayers:      2,
		ReadyCountdown:  3 * time.Second,
		AutoCountdown:   8 * time.Second,
		ResultsDuration: 5 * time.Second,
		OnStart:         d.start,
	}, &d.meta.LobbyMeta)
	d.Lobby.Init(r)
	r.Meta = &d.meta
}

func (d *duel) OnMessage(r *game.Room, p *game.Player, event string, data json.RawMessage) {
	if d.Lobby.Handle(r, p, event, data) {
		return
	}
	if event == "pick" && r.Phase == game.PhaseLobby && !p.Spectator {
		var a struct{ Char int }
		json.Unmarshal(data, &a)
		if a.Char >= 0 && a.Char < len(sim.Chars) {
			d.meta.Picks[p.ID] = a.Char
			r.Publish()
		}
	}
}

func (d *duel) OnLeave(r *game.Room, p *game.Player) {
	if r.Phase == game.PhaseLobby {
		delete(d.meta.Picks, p.ID)
	}
	d.Lobby.OnLeave(r, p)
	if r.Phase == game.PhasePlaying && len(r.Players()) == 0 {
		d.abandoned = true
		d.finish(r)
	}
}

func (d *duel) start(r *game.Room) {
	ps := r.Players()
	if len(ps) != 2 {
		// Not enough fighters (someone left during the countdown).
		r.Phase, r.Open = game.PhaseLobby, true
		return
	}
	chars := [2]int{}
	d.fighters = nil
	for i, p := range ps {
		chars[i] = d.meta.Picks[p.ID]
		d.fighters = append(d.fighters, ResultPlayer{ID: p.ID, Name: p.Name, Char: chars[i]})
	}
	d.match = sim.New(chars[0], chars[1])
	d.abandoned = false
	d.meta.Result = nil
	d.meta.Fighters = d.fighters
	m := d.match
	r.StartRollback(game.RollbackConfig{
		Delay:      600 * time.Millisecond,
		HashEvery:  60,
		Hash:       m.Hash,
		Spectators: true,
		Params:     map[string]any{"chars": chars},
	})
}

func (d *duel) OnFrame(r *game.Room, frame uint32, inputs []uint32) {
	if d.match == nil {
		return
	}
	d.match.Step(inputs)
	if d.match.Over() && d.match.PhaseT >= 60 {
		d.finish(r)
	}
}

func (d *duel) finish(r *game.Room) {
	m := d.match
	if m == nil {
		return
	}
	d.match = nil
	res := &Result{Winner: m.Winner, Wins: m.Wins, Players: d.fighters}
	if !d.abandoned && len(d.fighters) == 2 && d.fighters[0].ID != d.fighters[1].ID {
		places := [2]int{1, 1}
		switch m.Winner {
		case 0:
			places[1] = 2
		case 1:
			places[0] = 2
		}
		changes, err := rating.Record(d.db, []rating.Entry{
			{ID: d.fighters[0].ID, Name: d.fighters[0].Name, Place: places[0]},
			{ID: d.fighters[1].ID, Name: d.fighters[1].Name, Place: places[1]},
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
	r.StopRollback(res)
	d.meta.Result = res
	d.meta.Fighters = nil
	d.Lobby.Finish(r)
}
