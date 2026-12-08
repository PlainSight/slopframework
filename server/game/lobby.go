package game

import (
	"encoding/json"
	"errors"
	"time"
)

var errMatchRunning = errors.New("match in progress")

// Lobby phases (Room.Phase).
const (
	PhaseLobby   = "lobby"
	PhasePlaying = "playing"
	PhaseResults = "results"
)

// LobbyMeta is the lobby part of a room's Meta. Embed it in your game's meta
// struct so its fields are published flat: {"host": ..., "countdown": ...}.
type LobbyMeta struct {
	Host      string  `json:"host"`
	Countdown float64 `json:"countdown"` // seconds until start; 0 = no countdown
}

// LobbyConfig configures a Lobby.
type LobbyConfig struct {
	// MinPlayers needed for the automatic countdown (default 2).
	MinPlayers int
	// MinHostStart is how many players the host needs to force a start (default MinPlayers).
	MinHostStart int
	// ReadyCountdown runs once everyone is ready or the host presses start (default 3s).
	ReadyCountdown time.Duration
	// AutoCountdown starts in public rooms once MinPlayers are present (0 = never).
	AutoCountdown time.Duration
	// ResultsDuration is how long the results phase lasts before the lobby reopens (default 6s).
	ResultsDuration time.Duration
	// OnStart is called when the countdown ends: start the match here.
	OnStart func(r *Room)
}

// Lobby implements the common match flow: lobby (host, ready flags,
// countdowns) -> playing -> results -> lobby. Embed *Lobby in a room handler
// to inherit OnJoin/OnJoined/OnLeave/OnMessage/OnTick; call Lobby.Init from
// your Init and Finish when the match ends. Clients send the room messages
// "ready" {ready: bool} and "start" (host only).
//
// If your handler overrides one of these methods, call the Lobby's version
// from it.
type Lobby struct {
	Cfg     LobbyConfig
	Meta    *LobbyMeta
	countAt time.Time
	shown   int
}

// NewLobby returns a Lobby that publishes into meta.
func NewLobby(cfg LobbyConfig, meta *LobbyMeta) *Lobby {
	if cfg.MinPlayers <= 0 {
		cfg.MinPlayers = 2
	}
	if cfg.MinHostStart <= 0 {
		cfg.MinHostStart = cfg.MinPlayers
	}
	if cfg.ReadyCountdown <= 0 {
		cfg.ReadyCountdown = 3 * time.Second
	}
	if cfg.ResultsDuration <= 0 {
		cfg.ResultsDuration = 6 * time.Second
	}
	return &Lobby{Cfg: cfg, Meta: meta}
}

// Init puts the room in the lobby phase.
func (l *Lobby) Init(r *Room) {
	r.Phase, r.Open = PhaseLobby, true
}

// OnJoin rejects players while a match runs and assigns a host.
func (l *Lobby) OnJoin(r *Room, p *Player) error {
	if r.Phase != PhaseLobby {
		return errMatchRunning
	}
	if l.Meta.Host == "" {
		l.Meta.Host = p.ID
	}
	return nil
}

// OnJoined re-evaluates the countdown once the player is in the room.
func (l *Lobby) OnJoined(r *Room, p *Player) {
	if !p.Spectator {
		l.update(r)
	}
}

// OnLeave hands the host role on and re-evaluates the countdown.
func (l *Lobby) OnLeave(r *Room, p *Player) {
	if l.Meta.Host == p.ID {
		l.Meta.Host = ""
		if ps := r.Players(); len(ps) > 0 {
			l.Meta.Host = ps[0].ID
		}
	}
	if r.Phase == PhaseLobby {
		l.update(r)
	}
}

// OnMessage handles "ready" and "start".
func (l *Lobby) OnMessage(r *Room, p *Player, event string, data json.RawMessage) {
	l.Handle(r, p, event, data)
}

// Handle is OnMessage with a result, for handlers that add their own events.
func (l *Lobby) Handle(r *Room, p *Player, event string, data json.RawMessage) bool {
	if p.Spectator {
		return false
	}
	switch event {
	case "ready":
		if r.Phase != PhaseLobby {
			return true
		}
		var d struct{ Ready bool }
		json.Unmarshal(data, &d)
		p.Ready = d.Ready
		l.update(r)
		r.Publish()
		return true
	case "start":
		if r.Phase == PhaseLobby && p.ID == l.Meta.Host && len(r.Players()) >= l.Cfg.MinHostStart {
			l.countAt = time.Now().Add(l.Cfg.ReadyCountdown)
			l.publish(r)
		}
		return true
	}
	return false
}

// OnTick runs the countdown.
func (l *Lobby) OnTick(r *Room, tick uint64) {
	if r.Phase != PhaseLobby || l.countAt.IsZero() {
		return
	}
	left := time.Until(l.countAt)
	if left <= 0 {
		l.countAt = time.Time{}
		l.Meta.Countdown = 0
		if len(r.Players()) == 0 {
			return
		}
		r.Phase, r.Open = PhasePlaying, false
		if l.Cfg.OnStart != nil {
			l.Cfg.OnStart(r)
		}
		r.Publish()
		return
	}
	if s := int(left.Seconds()); s != l.shown {
		l.shown = s
		l.publish(r)
	}
}

// Finish moves to the results phase, clears ready flags and reopens the
// lobby after ResultsDuration. Publishes the room.
func (l *Lobby) Finish(r *Room) {
	r.Phase = PhaseResults
	for _, p := range r.Players() {
		p.Ready = false
	}
	r.Publish()
	r.After(l.Cfg.ResultsDuration, func() {
		if r.Phase != PhaseResults {
			return
		}
		r.Phase, r.Open = PhaseLobby, true
		l.update(r)
	})
}

// update starts or stops the automatic countdown.
func (l *Lobby) update(r *Room) {
	ps := r.Players()
	allReady := len(ps) >= l.Cfg.MinPlayers
	for _, p := range ps {
		allReady = allReady && p.Ready
	}
	switch {
	case len(ps) < l.Cfg.MinPlayers:
		// The host may still have forced a start with fewer players.
		if len(ps) < l.Cfg.MinHostStart {
			l.countAt = time.Time{}
		}
	case allReady:
		if l.countAt.IsZero() || time.Until(l.countAt) > l.Cfg.ReadyCountdown {
			l.countAt = time.Now().Add(l.Cfg.ReadyCountdown)
		}
	case !r.Private && l.Cfg.AutoCountdown > 0 && l.countAt.IsZero():
		l.countAt = time.Now().Add(l.Cfg.AutoCountdown)
	}
	l.publish(r)
}

func (l *Lobby) publish(r *Room) {
	if l.countAt.IsZero() {
		l.Meta.Countdown = 0
	} else {
		l.Meta.Countdown = time.Until(l.countAt).Seconds()
	}
	r.Publish()
}
