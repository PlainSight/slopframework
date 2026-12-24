// Package server is the game server of our RTS, a small module for slopframework.
//
// It uses the framework's login, rooms and lockstep relay. The server never runs the game: each player's
// computer does, and the server only passes their commands along. It stores no game data of its own.
//
// The game is a desktop program, not a web page, so no browser origin is allowed to connect.
package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/plainsight/slopframework/server/game"
)

const (
	// Name is the game's name: the web path /games/rts/ and the audience of the login token.
	Name = "rts"
	// RoomKind is the one kind of room players create and join.
	RoomKind = "match"
	// MaxPlayers is the number of seats in a room: one against one.
	MaxPlayers = 2
	// TurnEvery is how many server ticks make one turn. 2 ticks at 20 ticks a second is 10 turns a second.
	TurnEvery = 2
	// HashEvery is how often, in turns, both computers report a fingerprint of their game state, so that a
	// difference between them is noticed within about a second.
	HashEvery = 10
	// rejoinWindow must be above zero: with zero the framework turns a lost connection into a surrender.
	// It is for matches of games that cannot come back (below holdProto): the match ends at once, so nothing
	// waits this long.
	rejoinWindow = 60 * time.Second
	// holdProto is the first message version whose games can wait for a missing player and come back into a
	// running match. A seat is held only when both games say at least this.
	holdProto = 2
	// holdWindow is how long such a seat is held: longer than any match, because when the window runs out the
	// framework surrenders for the missing player, and that is for the players to decide (D-01).
	holdWindow = 24 * time.Hour
)

// Options are the timings of the server. A value left at zero means "use the default" (see Defaults).
type Options struct {
	// TickRate is the number of server ticks a second.
	TickRate int
	// StartDelay is the wait between the start of a match and its first turn.
	StartDelay time.Duration
	// Countdown is the countdown after both players have said they are ready.
	Countdown time.Duration
	// Silence is how long a player may send nothing during a match before the match is ended.
	Silence time.Duration
	// ReportWait is how long the server waits for the second player to report the result.
	ReportWait time.Duration
	// CloseAfter is how long the room stays open after its match has ended.
	CloseAfter time.Duration
	// SyncTimeout is how long play waits for a returned player who is catching up. After it play goes on and
	// that game keeps catching up.
	SyncTimeout time.Duration
	// ClaimAfter is how long a player must have been missing before the waiting player can end the match and
	// win it (D-01, D-02).
	ClaimAfter time.Duration
	// AwayLimit is how long a player may be missing in one match in all: once their absences add up to it, the
	// waiting player can end the match without waiting for ClaimAfter again (D-01).
	AwayLimit time.Duration
	// ReapAfter is how long a match that holds its seats is kept after the last player has gone.
	ReapAfter time.Duration
}

// Defaults are the timings used in normal play.
func Defaults() Options {
	return Options{
		TickRate:   20,
		StartDelay: time.Second,
		Countdown:  3 * time.Second,
		Silence:    10 * time.Second,
		ReportWait: 15 * time.Second,
		CloseAfter: 5 * time.Second,
		// Two minutes is far more than a long match takes to play again (planning default 3 of phase 8).
		SyncTimeout: 2 * time.Minute,
		ClaimAfter:  60 * time.Second,
		// The lead's number: "make it 2 minutes" (2026-12-25).
		AwayLimit: 2 * time.Minute,
		ReapAfter: 10 * time.Minute,
	}
}

// filled replaces the values left at zero by the defaults and refuses values that cannot work.
func (o Options) filled() (Options, error) {
	d := Defaults()
	if o.TickRate == 0 {
		o.TickRate = d.TickRate
	}
	if o.TickRate < 1 || o.TickRate > 1000 {
		return o, fmt.Errorf("rts: the tick rate must be 1 to 1000 a second, not %d", o.TickRate)
	}
	for _, t := range []struct {
		name  string
		value *time.Duration
		def   time.Duration
	}{
		{"start delay", &o.StartDelay, d.StartDelay},
		{"countdown", &o.Countdown, d.Countdown},
		{"silence limit", &o.Silence, d.Silence},
		{"report wait", &o.ReportWait, d.ReportWait},
		{"close delay", &o.CloseAfter, d.CloseAfter},
		{"sync timeout", &o.SyncTimeout, d.SyncTimeout},
		{"wait before ending a match", &o.ClaimAfter, d.ClaimAfter},
		{"limit on the time missing in all", &o.AwayLimit, d.AwayLimit},
		{"wait before closing an empty match", &o.ReapAfter, d.ReapAfter},
	} {
		if *t.value < 0 {
			return o, fmt.Errorf("rts: the %s cannot be negative (%v)", t.name, *t.value)
		}
		if *t.value == 0 {
			*t.value = t.def
		}
	}
	return o, nil
}

// New builds the RTS game server. cfg needs a PublicKey or an IdentityURL, as for any game of the framework.
// cfg.OriginPatterns must stay empty: the framework then accepts only requests without a foreign Origin
// header, so a web page cannot connect with a player's login.
func New(cfg game.Config, opts Options) (*game.Server, error) {
	if len(cfg.OriginPatterns) > 0 {
		return nil, errors.New("rts: leave Config.OriginPatterns empty; the game is a desktop program that sends no Origin header, so no web page may connect")
	}
	if cfg.Name == "" {
		cfg.Name = Name
	}
	opts, err := opts.filled()
	if err != nil {
		return nil, err
	}
	srv := game.New(cfg)
	srv.DefineRoom(RoomKind, MaxPlayers, func() game.RoomHandler { return &match{opts: opts} })
	return srv, nil
}

// match is one room. The framework calls it on the room's own goroutine, so it needs no locks.
type match struct {
	opts Options
	// lobby is what the room keeps before the match (lobby.go).
	lobby
	// running is what it keeps about the match being played (match.go).
	running
}

// The framework finds optional methods by their exact shape; this stops the build if one is misspelled.
var (
	_ game.JoinedHandler  = (*match)(nil)
	_ game.LeaveHandler   = (*match)(nil)
	_ game.MessageHandler = (*match)(nil)
	_ game.TurnHandler    = (*match)(nil)
	_ game.DesyncHandler  = (*match)(nil)
	_ game.DropHandler    = (*match)(nil)
	_ game.RejoinHandler  = (*match)(nil)
	_ game.TickHandler    = (*match)(nil)
)

// Init prepares a new room.
func (m *match) Init(r *game.Room) {
	r.SetTickRate(m.opts.TickRate) // the framework needs a tick rate before a lockstep match can start
	m.refresh(r)
}

// OnJoined seats a new player and removes spectators: a match is for its two players. The framework cannot
// refuse them any earlier.
func (m *match) OnJoined(r *game.Room, p *game.Player) {
	if p.Spectator {
		r.Kick(p)
		return
	}
	m.enter(r, p)
}

// OnLeave is told when a player leaves: before the match the lobby rules take it, afterwards the match rules.
// A removed spectator arrives here too and changes nothing.
func (m *match) OnLeave(r *game.Room, p *game.Player) {
	switch {
	case p.Spectator:
	case m.started:
		m.leftMatch(r, p)
	default:
		m.depart(r, p)
	}
}

// OnMessage takes what a player's computer sends. Anything unknown or unreadable is ignored.
func (m *match) OnMessage(r *game.Room, p *game.Player, event string, data json.RawMessage) {
	if p.Spectator {
		return
	}
	if m.started {
		m.matchMessage(r, p, event, data)
		return
	}
	if s := seatOf(p); s == nil || !s.read(time.Now()) {
		return
	}
	switch event {
	case "info":
		m.info(r, p, data)
	case "map":
		m.chooseMap(r, p, data)
	case "colour":
		m.chooseColour(r, p, data)
	case "ready":
		m.ready(r, p, data)
	}
}
