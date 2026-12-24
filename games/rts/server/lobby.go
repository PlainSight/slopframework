package server

// The room before a match: who is host, which map, who holds which colour, whether the two copies of the game
// are the same, who is ready, and the countdown to the start (D-01 to D-08, D-17). These rules are kept here
// because both players can trust the server, and nobody has to trust the other player's program.
//
// Everything a player sends is untrusted: each message is read into explicit fields, numbers are range-checked,
// and the sender is always the player the framework names, never anything written in the message. Log lines
// name the room and the reason, never a player, an address or the text of a message.

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/plainsight/slopframework/server/game"
)

const (
	// colourCount is the number of team colours a player can choose from (D-06).
	colourCount = 8
	// maxBuildBytes, maxBuildMaps and maxMapName bound a build description, as the game's buildCheck.ts does.
	maxBuildBytes = 4096
	maxBuildMaps  = 16
	maxMapName    = 64
	// maxChanges is how many lobby messages of one player are read in one second; a person clicks a few times.
	// Without a limit one program can make the room publish so often that a connection falls too far behind, and
	// the framework then closes it (T-07-34).
	maxChanges = 40
)

var (
	// matchName is the only form a map name may have, so a name can never be a path.
	matchName = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	// hexHash is a fingerprint. Lower case only: fingerprints are compared letter by letter.
	hexHash = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// buildInfo is what one copy of the game says about itself (tools/build-info.ts). A field that is missing or
// not in the expected form is left empty, and an empty field never counts as equal to anything (DATA-03).
type buildInfo struct {
	Proto  int64      `json:"proto"`
	Sim    int64      `json:"sim"`
	Build  string     `json:"build"`
	Data   string     `json:"data"`
	Limits string     `json:"limits"`
	Maps   []buildMap `json:"maps"`
}

type buildMap struct {
	Name string `json:"name"`
	Hash string `json:"hash"`
}

// The names of the differences, in the order they are always listed (buildCheck.ts).
var buildFields = []string{"proto", "sim", "build", "data", "limits", "maps"}

// onlyFields reads value as an object that has no field besides the known ones, or returns nil.
func onlyFields(value json.RawMessage, known []string) map[string]json.RawMessage {
	var fields map[string]json.RawMessage
	if json.Unmarshal(value, &fields) != nil {
		return nil
	}
	for name := range fields {
		if !slices.Contains(known, name) {
			return nil
		}
	}
	return fields
}

// readBuild reads a build description. It returns nil when the whole of it cannot be used: too long, not an
// object, or with a field this server does not know.
func readBuild(value json.RawMessage) *buildInfo {
	if len(value) > maxBuildBytes {
		return nil
	}
	fields := onlyFields(value, buildFields)
	if fields == nil {
		return nil
	}
	return &buildInfo{
		Proto:  readVersion(fields["proto"]),
		Sim:    readVersion(fields["sim"]),
		Build:  readHash(fields["build"]),
		Data:   readHash(fields["data"]),
		Limits: readHash(fields["limits"]),
		Maps:   readMaps(fields["maps"]),
	}
}

// readVersion returns a whole number above zero that the game can also hold exactly, or 0.
func readVersion(value json.RawMessage) int64 {
	var n float64
	if json.Unmarshal(value, &n) != nil || n < 1 || n > 1<<53-1 || n != math.Trunc(n) {
		return 0
	}
	return int64(n)
}

func readHash(value json.RawMessage) string {
	var s string
	if json.Unmarshal(value, &s) != nil || !hexHash.MatchString(s) {
		return ""
	}
	return s
}

func readMaps(value json.RawMessage) []buildMap {
	var entries []json.RawMessage
	if json.Unmarshal(value, &entries) != nil || len(entries) == 0 || len(entries) > maxBuildMaps {
		return nil
	}
	maps := make([]buildMap, 0, len(entries))
	for _, entry := range entries {
		fields := onlyFields(entry, []string{"name", "hash"})
		if fields == nil {
			return nil
		}
		var name string
		if json.Unmarshal(fields["name"], &name) != nil || len(name) > maxMapName || !matchName.MatchString(name) {
			return nil
		}
		hash := readHash(fields["hash"])
		if hash == "" || slices.ContainsFunc(maps, func(m buildMap) bool { return m.Name == name }) {
			return nil
		}
		maps = append(maps, buildMap{name, hash})
	}
	return maps
}

// differences names what differs between two descriptions; it is empty only when both are complete and equal.
func differences(a, b *buildInfo) []string {
	if a == nil || b == nil {
		return slices.Clone(buildFields)
	}
	same := []bool{
		a.Proto != 0 && a.Proto == b.Proto,
		a.Sim != 0 && a.Sim == b.Sim,
		a.Build != "" && a.Build == b.Build,
		a.Data != "" && a.Data == b.Data,
		a.Limits != "" && a.Limits == b.Limits,
		a.Maps != nil && slices.Equal(a.Maps, b.Maps),
	}
	out := []string{}
	for i, name := range buildFields {
		if !same[i] {
			out = append(out, name)
		}
	}
	return out
}

func sameBuild(a, b *buildInfo) bool {
	if a == nil || b == nil {
		return a == b
	}
	x, errX := json.Marshal(a)
	y, errY := json.Marshal(b)
	return errX == nil && errY == nil && bytes.Equal(x, y)
}

// seat is what the room keeps for one player, in Player.Data.
type seat struct {
	build  *buildInfo // nil until a description that can be read has arrived
	colour int
	// since and messages count the lobby messages of the current second (maxChanges).
	since    time.Time
	messages int
}

// read counts one lobby message and says whether it is still within the limit.
func (s *seat) read(now time.Time) bool {
	if now.Sub(s.since) >= time.Second {
		s.since, s.messages = now, 0
	}
	s.messages++
	return s.messages <= maxChanges
}

func seatOf(p *game.Player) *seat {
	s, _ := p.Data.(*seat)
	return s
}

// lobby is what one room keeps before its match.
type lobby struct {
	host    *game.Player
	mapName string // empty until the host's description names the maps
	// countdown is the number of whole seconds left, 0 when no countdown runs.
	countdown int
	// generation goes up whenever a countdown begins or stops. A timer cannot be taken back, so each one
	// remembers its generation and does nothing when it is no longer the current one.
	generation int
	// started is set when the match starts; from then on the lobby rules change nothing.
	started bool
}

// roomMeta is published with every room.update. A new value is built each time and never changed afterwards,
// because the framework may still be writing the old one to a connection.
type roomMeta struct {
	Host      string         `json:"host"`
	HostName  string         `json:"hostName"`
	Map       string         `json:"map"`
	Maps      []string       `json:"maps"`
	Colours   map[string]int `json:"colours"`
	Countdown int            `json:"countdown"`
	Mismatch  []string       `json:"mismatch"`
	// Extras says which of the later additions this server has: 1 holds the seat of a dropped player. A server
	// without it names none, so a game can tell which server it talks to.
	Extras int `json:"extras"`
	// ClaimAfter is how many whole seconds a player must have been missing before the other one can end the
	// match. The game shows its button by this number, so that it and the server's rule cannot drift apart.
	ClaimAfter int `json:"claimAfter"`
}

// hostMaps are the names of the maps the host's copy of the game has.
func (m *match) hostMaps() []string {
	names := []string{}
	if m.host == nil {
		return names
	}
	if s := seatOf(m.host); s != nil && s.build != nil {
		for _, entry := range s.build.Maps {
			names = append(names, entry.Name)
		}
	}
	return names
}

// settleMap keeps the chosen map if the host has it, and otherwise takes the host's first one.
func (m *match) settleMap(r *game.Room) {
	names := m.hostMaps()
	if len(names) == 0 || slices.Contains(names, m.mapName) {
		return
	}
	m.mapName = names[0]
	m.unready(r)
}

// mismatch is empty while a player is alone: there is nobody to differ from, and ready needs two anyway.
func (m *match) mismatch(r *game.Room) []string {
	players := r.Players()
	if len(players) != MaxPlayers {
		return []string{}
	}
	var builds [MaxPlayers]*buildInfo
	for i, p := range players {
		if s := seatOf(p); s != nil {
			builds[i] = s.build
		}
	}
	return differences(builds[0], builds[1])
}

// refresh writes the room's lobby facts into what the framework publishes and lists.
func (m *match) refresh(r *game.Room) {
	// Until the host's description names the maps, the room names none; the choice itself is kept.
	maps := m.hostMaps()
	shown := m.mapName
	if !slices.Contains(maps, shown) {
		shown = ""
	}
	meta := roomMeta{Map: shown, Maps: maps, Colours: map[string]int{}, Countdown: m.countdown, Mismatch: m.mismatch(r), Extras: 1,
		ClaimAfter: wholeSeconds(m.opts.ClaimAfter)}
	hostName := ""
	if m.host != nil {
		meta.Host, meta.HostName, hostName = m.host.ID, m.host.Name, m.host.Name
	}
	for _, p := range r.Players() {
		if s := seatOf(p); s != nil {
			meta.Colours[p.ID] = s.colour
		}
	}
	r.Meta = meta
	if !m.started {
		// The open list carries no more than this label, so it names the map and the host.
		r.Phase = "lobby|" + shown + "|" + strings.ReplaceAll(hostName, "|", "")
	}
}

// wholeSeconds is a duration in seconds, rounded up and at least 1.
func wholeSeconds(d time.Duration) int {
	return max(1, int((d+time.Second-1)/time.Second))
}

func (m *match) publish(r *game.Room) {
	m.refresh(r)
	r.Publish()
}

func (m *match) stopCountdown() {
	m.generation++
	m.countdown = 0
}

// unready stops a countdown and takes back both ready marks.
func (m *match) unready(r *game.Room) {
	m.stopCountdown()
	for _, p := range r.Players() {
		p.Ready = false
	}
}

// enter gives a new player the lowest free colour; the first one is the host. The framework publishes.
func (m *match) enter(r *game.Room, p *game.Player) {
	m.unready(r)
	taken := [colourCount]bool{}
	for _, other := range r.Players() {
		if s := seatOf(other); s != nil && other != p {
			taken[s.colour] = true
		}
	}
	colour := 0
	for colour < colourCount-1 && taken[colour] {
		colour++
	}
	p.Data = &seat{colour: colour}
	if m.host == nil {
		m.host = p
	}
	m.refresh(r)
}

// depart handles a player leaving: the one who stays is the host now if the host left (D-08). Before the match
// they also lose their ready mark, which they gave to somebody else. During and after a match only the facts
// are brought up to date, so that what is published always describes the players who are there. The framework
// publishes afterwards.
func (m *match) depart(r *game.Room, p *game.Player) {
	if !m.started {
		m.unready(r)
	}
	if m.host == p {
		m.host = nil
		if players := r.Players(); len(players) > 0 {
			m.host = players[0]
			if !m.started {
				m.settleMap(r)
			}
		}
	}
	m.refresh(r)
}

// info stores a player's build description. A description that cannot be read is stored as none, so that it
// counts as different in every point.
func (m *match) info(r *game.Room, p *game.Player, data json.RawMessage) {
	var msg struct {
		Build json.RawMessage `json:"build"`
	}
	s := seatOf(p)
	if s == nil {
		return
	}
	var build *buildInfo
	if json.Unmarshal(data, &msg) == nil {
		build = readBuild(msg.Build)
	}
	if sameBuild(s.build, build) {
		return
	}
	s.build = build
	m.unready(r) // what either player said "ready" to has changed
	if p == m.host {
		m.settleMap(r)
	}
	m.publish(r)
}

// chooseMap is the host's choice among the maps of the host's own copy (D-02).
func (m *match) chooseMap(r *game.Room, p *game.Player, data json.RawMessage) {
	var msg struct {
		Name string `json:"name"`
	}
	if p != m.host || json.Unmarshal(data, &msg) != nil || msg.Name == m.mapName || !slices.Contains(m.hostMaps(), msg.Name) {
		return
	}
	m.mapName = msg.Name
	m.unready(r)
	m.publish(r)
}

// chooseColour takes a free colour (D-06). The room handles one message at a time, so of two players asking
// for the same colour the first one handled gets it. A ready player's colour is locked.
func (m *match) chooseColour(r *game.Room, p *game.Player, data json.RawMessage) {
	var msg struct {
		Index *int `json:"index"`
	}
	s := seatOf(p)
	if s == nil || p.Ready || json.Unmarshal(data, &msg) != nil || msg.Index == nil || *msg.Index < 0 || *msg.Index >= colourCount {
		return
	}
	for _, other := range r.Players() {
		if o := seatOf(other); o != nil && o.colour == *msg.Index {
			return // taken, or already this player's own
		}
	}
	s.colour = *msg.Index
	m.publish(r)
}

func bothReady(players []*game.Player) bool {
	return len(players) == MaxPlayers && !slices.ContainsFunc(players, func(p *game.Player) bool { return !p.Ready })
}

// ready marks a player as ready or not (D-03). Ready needs two players with equal copies of the game (D-17).
func (m *match) ready(r *game.Room, p *game.Player, data json.RawMessage) {
	var msg struct {
		Ready *bool `json:"ready"`
	}
	if json.Unmarshal(data, &msg) != nil || msg.Ready == nil || *msg.Ready == p.Ready {
		return
	}
	if !*msg.Ready {
		p.Ready = false
		m.stopCountdown()
		m.publish(r)
		return
	}
	if len(r.Players()) != MaxPlayers {
		return
	}
	if len(m.mismatch(r)) > 0 {
		return // no log line: a program could ask again and again
	}
	p.Ready = true
	if bothReady(r.Players()) {
		m.generation++
		m.countDown(r, m.generation, m.opts.Countdown)
		return
	}
	m.publish(r)
}

// countDown publishes the whole seconds left, once a second, and starts the match when none are left.
func (m *match) countDown(r *game.Room, generation int, left time.Duration) {
	m.countdown = int((left + time.Second - 1) / time.Second)
	step := left - time.Duration(m.countdown-1)*time.Second
	m.publish(r)
	r.After(step, func() {
		if generation != m.generation || m.started {
			return
		}
		if left > step {
			m.countDown(r, generation, left-step)
			return
		}
		m.countdown = 0
		m.start(r)
	})
}

// swapSides draws which side each player starts on (D-07). Both computers are sent the same draw.
func swapSides() bool {
	var b [1]byte
	rand.Read(b[:]) // never fails (crypto/rand)
	return b[0]&1 == 1
}

// startParams is sent to both computers with the start of a match. Colours and Builds are by lockstep seat.
type startParams struct {
	Map     string       `json:"map"`
	Swap    bool         `json:"swap"`
	Colours []int        `json:"colours"`
	Builds  []*buildInfo `json:"builds"`
}

// start begins the match, after checking once more that both are there, ready and equal (D-17). From here the
// server only clocks turns and passes commands along.
func (m *match) start(r *game.Room) {
	players := r.Players() // in the order in which StartLockstep numbers the seats
	if !bothReady(players) || len(m.mismatch(r)) > 0 || !slices.Contains(m.hostMaps(), m.mapName) {
		r.Server().Log().Warn("match not started", "room", r.ID, "reason", "the room changed during the countdown")
		m.unready(r)
		m.publish(r)
		return
	}
	params := startParams{Map: m.mapName, Swap: swapSides()}
	for _, p := range players {
		s := seatOf(p)
		params.Colours = append(params.Colours, s.colour)
		params.Builds = append(params.Builds, s.build)
	}
	// Games that can come back get their seat held if the connection drops (D-01).
	window := rejoinWindow
	if holdsSeats(players) {
		window = holdWindow
	}
	m.started = true
	r.Open = false
	r.Phase = "playing"
	r.Server().Log().Info("match started", "room", r.ID)
	r.StartLockstep(game.LockstepConfig{
		TurnEvery:    TurnEvery,
		Delay:        m.opts.StartDelay,
		HashEvery:    HashEvery,
		RejoinWindow: window,
		ResumeDelay:  resumeDelay,
		SyncTimeout:  m.opts.SyncTimeout,
		Params:       params,
	})
	m.begin(r, players)
	m.publish(r)
}
