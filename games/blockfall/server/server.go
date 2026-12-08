// Package server is the Blockfall game server: lobby + versus rooms using the
// rollback relay, spectators via state sync, ratings in SQLite. The match
// flow (host, ready, countdowns, results) comes from game.Lobby.
package server

import (
	"crypto/rand"
	"encoding/binary"
	"errors"
	"time"

	"github.com/plainsight/slopframework/games/blockfall/sim"
	"github.com/plainsight/slopframework/server/game"
	"github.com/plainsight/slopframework/server/store"
	"github.com/plainsight/slopframework/server/wire"
)

const (
	TickRate        = 60
	MaxPlayers      = 8
	ReadyCountdown  = 3 * time.Second
	QuickCountdown  = 15 * time.Second
	ResultsDuration = 6 * time.Second
)

var migrations = []string{
	`CREATE TABLE players (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		rating REAL NOT NULL DEFAULT 1500,
		rd REAL NOT NULL DEFAULT 350,
		vol REAL NOT NULL DEFAULT 0.06,
		games INTEGER NOT NULL DEFAULT 0,
		wins INTEGER NOT NULL DEFAULT 0,
		lines INTEGER NOT NULL DEFAULT 0,
		best_lines INTEGER NOT NULL DEFAULT 0,
		updated INTEGER NOT NULL DEFAULT 0);
	 CREATE INDEX players_rating ON players(rating DESC);
	 CREATE TABLE matches (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		started INTEGER NOT NULL,
		ended INTEGER NOT NULL,
		seed INTEGER NOT NULL,
		frames INTEGER NOT NULL,
		results TEXT NOT NULL);`,
}

// New builds the Blockfall server. cfg.Name defaults to "blockfall"; cfg.DB is required.
func New(cfg game.Config) (*game.Server, error) {
	if cfg.Name == "" {
		cfg.Name = "blockfall"
	}
	if cfg.DB == nil {
		return nil, errors.New("blockfall: DB required")
	}
	if err := cfg.DB.Migrate(migrations); err != nil {
		return nil, err
	}
	srv := game.New(cfg)
	db := cfg.DB
	srv.DefineRoom("versus", MaxPlayers, func() game.RoomHandler { return &versus{db: db} })
	srv.HandleRPC("leaderboard", func(c *game.Call) (any, error) { return leaderboard(db, 20) })
	srv.HandleRPC("profile", func(c *game.Call) (any, error) { return profile(db, c.Session.PlayerID) })
	return srv, nil
}

type slotRecord struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Result is one player's line in rb.end / room meta.
type Result struct {
	Slot   int     `json:"slot"`
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	Place  int     `json:"place"`
	Lines  int     `json:"lines"`
	Sent   int     `json:"sent"`
	Rating float64 `json:"rating"`
	Delta  float64 `json:"delta"`
}

type meta struct {
	game.LobbyMeta
	Results []Result     `json:"results,omitempty"`
	Slots   []slotRecord `json:"slots,omitempty"` // players of the running match, by rollback slot
}

type versus struct {
	*game.Lobby
	db        *store.DB
	match     *sim.Match
	slots     []slotRecord
	started   time.Time
	meta      meta
	abandoned bool // everyone left mid-match: don't rate it
}

func (v *versus) Init(r *game.Room) {
	r.SetTickRate(TickRate)
	v.Lobby = game.NewLobby(game.LobbyConfig{
		MinPlayers:      2,
		MinHostStart:    1,
		ReadyCountdown:  ReadyCountdown,
		AutoCountdown:   QuickCountdown,
		ResultsDuration: ResultsDuration,
		OnStart:         v.start,
	}, &v.meta.LobbyMeta)
	v.Lobby.Init(r)
	r.Meta = &v.meta
}

func (v *versus) OnLeave(r *game.Room, p *game.Player) {
	v.Lobby.OnLeave(r, p)
	if r.Phase == game.PhasePlaying && len(r.Players()) == 0 {
		v.abandoned = true
		v.finish(r)
	}
}

func randomSeed() uint32 {
	var b [4]byte
	rand.Read(b[:])
	return binary.LittleEndian.Uint32(b[:])
}

func (v *versus) start(r *game.Room) {
	ps := r.Players()
	if len(ps) == 0 {
		return
	}
	seed := randomSeed()
	v.match = sim.New(len(ps), seed)
	v.slots = v.slots[:0]
	for _, p := range ps {
		v.slots = append(v.slots, slotRecord{p.ID, p.Name})
	}
	v.started = time.Now()
	v.abandoned = false
	v.meta.Slots = v.slots
	v.meta.Results = nil
	m := v.match
	r.StartRollback(game.RollbackConfig{
		Delay:     500 * time.Millisecond,
		HashEvery: 60,
		Hash:      func() uint32 { return m.Hash() },
		Params:    map[string]any{"seed": seed, "players": len(ps)},
	})
	r.EnableStateSync(3, true, func() []byte { return EncodeSnapshot(m) })
}

func (v *versus) OnFrame(r *game.Room, frame uint32, inputs []uint32) {
	if v.match == nil {
		return
	}
	v.match.Step(inputs)
	if v.match.Over {
		v.finish(r)
	}
}

func (v *versus) finish(r *game.Room) {
	m := v.match
	if m == nil {
		return
	}
	v.match = nil
	results := make([]Result, len(v.slots))
	for i, s := range v.slots {
		b := m.Players[i]
		place := b.Place
		if place == 0 {
			place = 1
		}
		results[i] = Result{Slot: i, ID: s.ID, Name: s.Name, Place: place, Lines: b.Lines, Sent: b.Sent}
	}
	if len(results) >= 2 && !v.abandoned {
		if err := recordMatch(v.db, v.started, m, results); err != nil {
			r.Server().Log().Error("record match", "err", err)
		}
	}
	r.StopRollback(map[string]any{"results": results, "frame": m.Frame})
	r.DisableStateSync()
	v.meta.Results = results
	v.meta.Slots = nil
	v.Lobby.Finish(r)
}

// EncodeSnapshot serialises the match for spectators (decoded by sim.js decodeSnapshot).
func EncodeSnapshot(m *sim.Match) []byte {
	w := wire.NewWriter(64 + len(m.Players)*(sim.W*sim.H+32))
	w.U32(uint32(m.Frame))
	w.U8(uint8(len(m.Players)))
	w.Bool(m.Over)
	w.I8(int8(m.Winner))
	for _, b := range m.Players {
		w.Bool(b.Alive)
		w.U8(uint8(b.Place))
		w.U8(uint8(b.Type))
		w.U8(uint8(b.Rot))
		w.I8(int8(b.X))
		w.I8(int8(b.Y))
		w.I8(int8(b.GhostY()))
		w.U8(uint8(b.Hold))
		for i := 0; i < sim.NextShown; i++ {
			w.U8(uint8(b.Queue[i]))
		}
		w.U16(uint16(b.IncomingTotal()))
		w.U16(uint16(b.Lines))
		w.U32(uint32(b.Score))
		w.U16(uint16(b.Sent))
		w.U8(uint8(b.Level))
		w.I8(int8(b.Combo))
		w.Bytes(b.Cells[:])
	}
	return w.B
}
