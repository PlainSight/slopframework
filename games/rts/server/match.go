package server

// How a match ends (D-09, D-13, D-14, D-16, planning default 15). The server never runs the game, so it knows only
// what it is told: the two result reports, the fingerprints the framework compares, whose surrender stood in a
// turn, and who is still there. A winner is named only for a finished match. Nothing here says who caused a
// desync, and log lines name the room, the turn and the reason, never a player.
//
// A match is finished when both games report the same result, or when one does and the other player's surrender
// stood in a turn and that player is gone. What a lost connection means depends on the two games.
//
// Games below message version holdProto cannot come back (phase 7): until this server has said how the match
// ended, a lost or silent player ends it with no winner, whatever the games have seen by then.
//
// When both games are at least that (D-01), a lost connection does not end the match. The framework holds the
// seat and stops the turn clock, so both games freeze. The player comes back into the same room, is sent every
// turn so far, plays them again and says when that is done; play goes on a moment later. A connection that has
// been silent for Options.Silence is closed by the server and then counts as lost like any other, so a pulled
// cable freezes the match too. Such a match still ends on reports, refusals, surrenders and desyncs.
//
// While somebody is missing it never ends by itself, except when nobody has been there for Options.ReapAfter
// (abandoned). Everything else is a player's decision, and ends the match as forfeit, which names the one who
// loses (D-02):
//
//   - claim: after Options.ClaimAfter by the server's clock the waiting player ends the match and wins it (D-01).
//     Each new drop starts that wait again, but all absences of one player in one match are added up, and once
//     they reach Options.AwayLimit the claim can be made at once (see absences for what counts). Nobody can claim
//     while the other one is connected, so a player who is back and catching up is safe for that long. A player
//     whose own report already says they did not win gets that report as the result instead. Where only the
//     missing player's report is there and it does not give the match to the waiting one, a claim ends it as
//     disputed, without a winner.
//   - giveup: a player gives up, at any time, also while the match is frozen.
//   - leaving the room on purpose while the match is frozen is giving up: the surrender the framework adds
//     would wait for a turn that does not come.
//
// Where the other player's report is already there, leaving ends the match by that report, as a surrender that
// stands in a turn does. A game that has come back is given Options.SyncTimeout for its report, not
// Options.ReportWait. None of this changes D-03's other half: a desync still names no winner.
//
// Closing the game window is meant to count as a drop (D-03); that is the game's side of these rules.

import (
	"encoding/json"
	"time"

	"github.com/plainsight/slopframework/server/game"
)

const (
	// checkEvery is how often, in real time, a running match is looked at for silence and for a missing report.
	checkEvery = time.Second
	// refuseTurns bounds how late a game may refuse the start. 50 turns are 5 seconds at 20 ticks a second:
	// enough for a slow connection to answer the start, and too early for anything to have been lost.
	refuseTurns = 50
	// maxLost is the largest loss count a result report may name, far above any army.
	maxLost = 1 << 20
	// leaveWait is how long the surrender of a player who left on purpose has to stand in a turn, in a match that
	// holds its seats. While turns flow it takes a tenth of a second.
	leaveWait = time.Second
	// resumeDelay is the countdown before play goes on after a return (the framework's usual one).
	resumeDelay = 3 * time.Second
	// maxCommandBytes is the longest command a match goes on with. A command names at most 512 units, about
	// 1.5 KB. The framework puts one command of any size up to 1 MiB into a turn and keeps every turn until the
	// match ends, so a program that sends such commands could fill the server's memory (T-07-34).
	maxCommandBytes = 8192
	// maxMatchBytes is the most all commands of one player may add up to in one match, each counted with
	// commandLogBytes beside its own bytes. The framework keeps every turn until the match ends and sends all of
	// them, as base64 in one message, to a player who comes back. Both players at this limit make 21.4 MiB of
	// that, and the game takes 24 MiB (tools/online/connection.ts); past it the other player could never return.
	// An order to 150 units is about 320 bytes, so this is over two hours of three such orders a second.
	maxMatchBytes = 8 << 20
	// commandLogBytes is what a command takes in the turn log beside its own bytes, at most.
	commandLogBytes = 8
)

// report is what one computer says about how the match ended. Both must say exactly the same.
type report struct {
	winner int64 // the winning seat, -1 for a draw
	turn   int64 // the turn that decided the match
	lost   [MaxPlayers]int64
	hash   int64 // fingerprint of the game state at the decision
}

// running is what the room knows about the match being played, everything by lockstep seat.
type running struct {
	// ids are the players' ids: the framework forgets the seat of a player whose connection dropped.
	ids [MaxPlayers]string
	// heard is when a room message of this player last arrived.
	heard [MaxPlayers]time.Time
	// left is set for a player who left on purpose, closed for one whose connection closed.
	left   [MaxPlayers]bool
	closed [MaxPlayers]bool
	// surrendered is set once an empty command of this seat stood in a turn, ordered once any other did.
	surrendered [MaxPlayers]bool
	ordered     [MaxPlayers]bool
	// sent is what the commands of this seat add up to so far (maxMatchBytes).
	sent       [MaxPlayers]int
	refused    [MaxPlayers]bool
	reports    [MaxPlayers]*report
	reportedAt time.Time // when the first report arrived
	desync     bool
	desyncTurn int64
	over       bool
	// holds is set when both games can come back: a lost connection then does not end the match.
	holds bool
	// seats are what the room kept for each player at the start: the framework makes a new Player for one who
	// comes back, and that one has nothing of it.
	seats [MaxPlayers]*seat
	// droppedAt is when the connection of a player who is missing closed; zero while the player is there.
	droppedAt [MaxPlayers]time.Time
	// away adds up how long each player has been missing (Options.AwayLimit).
	away absences
	// talk is what is kept for chat and pings (chat.go).
	talk talk
	// leftAt is when a player left on purpose.
	leftAt [MaxPlayers]time.Time
	// returnedAt is when a player last came back after a lost connection; zero for one who never had to.
	returnedAt [MaxPlayers]time.Time
}

// absences adds up how long each player has been missing in this match (D-01).
//
// Only time in which the match stands counts: from a lost connection until the server finalises turns again,
// without the countdown before the first of them. So a players' pause, which stops no turns, never counts. In that
// time the server knows who is connected and who lost the connection, but not whose game has caught up:
//
//   - one player is gone and the other one is there: it counts for the one who is gone;
//   - both are there and only one of them had been gone: it counts for that one, whose game is catching up.
//     Coming back and never getting ready so does not get round the limit;
//   - both are gone: nobody waits, so it counts for neither;
//   - both are there and both had been gone: the server cannot tell whose game it waits for, so it counts for
//     neither.
type absences struct {
	total   [MaxPlayers]time.Duration // booked up to since
	since   time.Time
	stalled bool
	turn    uint32 // the turn the standing match holds back
	// broke is set for a player who has lost the connection since the match stands.
	broke [MaxPlayers]bool
}

// counts says whether the time the match stands now is this player's.
func (m *match) counts(seat int) bool {
	other := 1 - seat
	return m.away.stalled && !m.closed[other] && (m.closed[seat] || (m.away.broke[seat] && !m.away.broke[other]))
}

// awayFor is how long this player has been missing in the match up to now.
func (m *match) awayFor(seat int, now time.Time) time.Duration {
	total := m.away.total[seat]
	if m.counts(seat) && now.After(m.away.since) {
		total += now.Sub(m.away.since)
	}
	return total
}

// book adds the time up to now to the totals. It is called before anything changes who is there.
func (m *match) book(now time.Time) {
	for seat := range m.away.total {
		m.away.total[seat] = m.awayFor(seat, now)
	}
	m.away.since = now
}

// goOn notices that turns flow again. The countdown before the first of them is nobody's time.
func (m *match) goOn(r *game.Room) {
	if m.away.stalled && r.LockstepTurn() > m.away.turn {
		m.book(time.Now().Add(-resumeDelay))
		m.away.stalled = false
	}
}

// OnTick looks every tick whether a standing match has gone on, so that the time is booked to within a tick.
func (m *match) OnTick(r *game.Room, _ uint64) { m.goOn(r) }

// claimWait is how long it is until the match can be ended against this missing player: what is left of ClaimAfter
// for this absence, or of AwayLimit for all of them, whichever is less (D-01).
func (m *match) claimWait(seat int, now time.Time) time.Duration {
	return max(0, min(m.opts.ClaimAfter-now.Sub(m.droppedAt[seat]), m.opts.AwayLimit-m.awayFor(seat, now)))
}

// tellWait tells the player who waits for a missing one how long it is until the match can be ended, so that their
// screen counts down what the server counts. A game that does not know this event counts ClaimAfter by itself.
func (m *match) tellWait(r *game.Room, missing int) {
	if m.over || !m.holds || !m.closed[missing] {
		return
	}
	// Rounded up, so that no screen offers the claim before the server takes it.
	ms := (m.claimWait(missing, time.Now()) + time.Millisecond - 1) / time.Millisecond
	for _, p := range r.Players() {
		if m.matchSeat(p) == 1-missing {
			p.Session.SendEvent("claimWait", map[string]any{"slot": missing, "ms": ms})
		}
	}
}

// holdsSeats says whether the match of these two players holds the seat of one whose connection drops.
func holdsSeats(players []*game.Player) bool {
	for _, p := range players {
		s := seatOf(p)
		if s == nil || s.build == nil || s.build.Proto < holdProto {
			return false
		}
	}
	return len(players) == MaxPlayers
}

// begin starts the bookkeeping of a match; players are in the order of their seats.
func (m *match) begin(r *game.Room, players []*game.Player) {
	m.running = running{holds: holdsSeats(players)}
	now := time.Now()
	for i, p := range players {
		m.ids[i], m.heard[i], m.seats[i] = p.ID, now, seatOf(p)
	}
	m.watch(r, m.generation)
}

// watch looks at the match once a second of real time, so that it does not depend on the tick rate.
func (m *match) watch(r *game.Room, generation int) {
	r.After(checkEvery, func() {
		if generation != m.generation || m.over {
			return
		}
		m.closeSilent(r)
		m.settle(r)
		if !m.over {
			m.watch(r, generation)
		}
	})
}

// closeSilent closes the connections that have said nothing for too long, where the seat is held: a pulled cable
// leaves a connection that looks open while turns would go on without its player. The framework then drops it
// like any other lost connection.
func (m *match) closeSilent(r *game.Room) {
	if !m.holds {
		return
	}
	now := time.Now()
	for _, p := range r.Players() {
		if seat := m.matchSeat(p); seat >= 0 && now.Sub(m.heard[seat]) >= m.opts.Silence {
			p.Session.Close()
		}
	}
}

// matchSeat is the seat a player has in the match, or -1.
func (m *match) matchSeat(p *game.Player) int {
	if m.started {
		for i, id := range m.ids {
			if id == p.ID {
				return i
			}
		}
	}
	return -1
}

// matchMessage takes what a player's computer sends once the match has started. Every message shows that the
// player is still there; "alive" is sent for nothing else.
func (m *match) matchMessage(r *game.Room, p *game.Player, event string, data json.RawMessage) {
	if seat := m.matchSeat(p); seat >= 0 {
		m.heard[seat] = time.Now()
	}
	switch event {
	case "result":
		m.result(r, p, data)
	case "refuse":
		m.refuse(r, p)
	case "claim": // neither has a body that is read
		m.claim(r, p)
	case "giveup":
		m.giveUp(r, p)
	case "chat":
		m.chat(r, p, data)
	case "ping":
		m.ping(r, p, data)
	}
}

// claim: the waiting player ends the match because the other one has been missing for long enough, this time or
// in all (D-01, D-02).
// Whether that is so is the server's knowledge alone: the seat of the connection the message came on, the other
// seat's drop and the server's own clock. In every other case nothing happens and nothing is answered.
func (m *match) claim(r *game.Room, p *game.Player) {
	seat := r.LockstepSlot(p)
	if m.over || !m.holds || seat < 0 || seat >= MaxPlayers {
		return
	}
	// A player who is back and catching up is connected: OnRejoin has cleared droppedAt.
	other := 1 - seat
	if !m.closed[other] || m.left[other] || m.droppedAt[other].IsZero() || m.claimWait(other, time.Now()) > 0 {
		return
	}
	// Nobody turns a defeat into a win because the winner lost the connection right after the last shot.
	if rep := m.reports[seat]; rep != nil && rep.winner != int64(seat) {
		m.finish(r, rep)
		return
	}
	if m.surrendered[seat] { // gave up already; the report is on its way
		return
	}
	// Nor into a win because the loser kept its report back: what the missing player's game saw is not overruled.
	if rep := m.reports[other]; rep != nil && rep.winner != int64(seat) {
		m.end(r, "disputed", nil)
		return
	}
	m.forfeit(r, other, true)
}

// giveUp: the player of this connection gives up (planning defaults 4 and 12). It needs no turn, so it also
// works while the match is frozen.
func (m *match) giveUp(r *game.Room, p *game.Player) {
	seat := r.LockstepSlot(p)
	if m.over || !m.holds || seat < 0 || seat >= MaxPlayers {
		return
	}
	m.forfeit(r, seat, false)
}

// result takes one player's report. The first one of each player stands.
func (m *match) result(r *game.Room, p *game.Player, data json.RawMessage) {
	seat := r.LockstepSlot(p) // -1 when no match is running
	if seat < 0 || seat >= MaxPlayers || m.reports[seat] != nil {
		return
	}
	var msg struct {
		Winner *int64  `json:"winner"`
		Turn   *int64  `json:"turn"`
		Lost   []int64 `json:"lost"`
		Hash   *int64  `json:"hash"`
	}
	if json.Unmarshal(data, &msg) != nil || msg.Winner == nil || msg.Turn == nil || msg.Hash == nil || len(msg.Lost) != MaxPlayers {
		return
	}
	// A match can only have been decided in a turn the server has already sent.
	if !within(*msg.Winner, -1, MaxPlayers-1) || !within(*msg.Turn, 0, int64(r.LockstepTurn())-1) || !within(*msg.Hash, 0, 1<<32-1) {
		return
	}
	rep := report{winner: *msg.Winner, turn: *msg.Turn, hash: *msg.Hash}
	for i, lost := range msg.Lost {
		if !within(lost, 0, maxLost) {
			return
		}
		rep.lost[i] = lost
	}
	if m.reports == [MaxPlayers]*report{} {
		m.reportedAt = time.Now()
	}
	m.reports[seat] = &rep
	m.settle(r)
}

// refuse: this player's game found at the start that it cannot play the match (tools/online/lobby.ts,
// refuseStart). That is not a surrender: nobody wins. The message carries nothing. It counts only at the very
// start, before this player has had an order or a surrender in a turn, so it is no way out of a lost match.
func (m *match) refuse(r *game.Room, p *game.Player) {
	seat := r.LockstepSlot(p)
	if seat < 0 || seat >= MaxPlayers || r.LockstepTurn() >= refuseTurns {
		return
	}
	if m.ordered[seat] || m.surrendered[seat] || m.reports[seat] != nil {
		return
	}
	m.refused[seat] = true
	m.settle(r)
}

// OnTurn sees the turns that carry commands. An empty command is a surrender, chosen or added for a player who left.
// A command longer than any the game writes, or more commands in one match than any player gives, ends the match
// without a winner and names the sender; ending it also frees the turns the framework has kept.
func (m *match) OnTurn(r *game.Room, turn uint32, cmds []game.LockstepCmd) {
	gaveUp := false
	for _, c := range cmds {
		if c.Slot < 0 || c.Slot >= MaxPlayers {
			continue
		}
		m.sent[c.Slot] += len(c.Data) + commandLogBytes
		if len(c.Data) > maxCommandBytes || m.sent[c.Slot] > maxMatchBytes {
			m.end(r, "dropped", map[string]any{"slot": c.Slot})
			return
		}
		if len(c.Data) == 0 {
			m.surrendered[c.Slot], gaveUp = true, true
		} else {
			m.ordered[c.Slot] = true
		}
	}
	if gaveUp {
		m.settle(r)
	}
}

// OnDesync is told when the two games report different fingerprints for a turn (D-14).
func (m *match) OnDesync(r *game.Room, turn uint32, _ map[int]uint32) {
	m.desync, m.desyncTurn = true, int64(turn)
	m.settle(r)
}

// OnDrop is told when a player's connection closes during the match (D-01, D-16). The clock is paused by then. A
// match that holds the seat goes on being frozen; settle ends any other one.
func (m *match) OnDrop(r *game.Room, p *game.Player) {
	seat := m.matchSeat(p)
	if seat >= 0 {
		now := time.Now()
		m.goOn(r)
		m.book(now)
		if !m.away.stalled {
			m.away.stalled, m.away.turn, m.away.broke = true, r.LockstepTurn(), [MaxPlayers]bool{}
		}
		m.away.broke[seat] = true
		m.closed[seat], m.droppedAt[seat] = true, now
	}
	m.depart(r, p)
	m.settle(r)
	if seat >= 0 {
		m.tellWait(r, seat)
	}
}

// OnRejoin is told when a dropped player is back in the seat. The framework has sent the turns so far and waits
// for the game to play them again. The seat is the framework's, never anything the player's computer says. The
// framework publishes afterwards.
func (m *match) OnRejoin(r *game.Room, p *game.Player) {
	seat := r.LockstepSlot(p)
	if seat < 0 || seat >= MaxPlayers {
		return
	}
	// The colour first: without it the room that is published cannot be read.
	p.Data = m.seats[seat]
	if m.host == nil {
		m.host = p
	}
	// A match of older games keeps its rules: who was gone stays gone.
	if m.holds {
		now := time.Now()
		m.book(now)
		m.closed[seat], m.heard[seat], m.droppedAt[seat], m.returnedAt[seat] = false, now, time.Time{}, now
	}
	m.sendChatLog(p)
	m.refresh(r)
	// One who comes back while the other one is missing waits for them from here on.
	m.tellWait(r, 1-seat)
}

// leftMatch: a player left on purpose during or after the match. The framework has put a surrender into the next
// turn. Where the seat is held the clock may stand, so that no such turn comes; settle is asked again a moment
// later.
func (m *match) leftMatch(r *game.Room, p *game.Player) {
	if seat := m.matchSeat(p); seat >= 0 {
		m.left[seat], m.leftAt[seat] = true, time.Now()
		if m.holds && !m.over {
			generation := m.generation
			r.After(leaveWait, func() {
				if generation == m.generation {
					m.settle(r)
				}
			})
		}
	}
	m.depart(r, p)
	m.settle(r)
}

// settle ends the match when what is known is enough to say how. It looks at everything, not only at what has just
// happened, and is asked again after every event that can change the answer, in whatever order they come.
func (m *match) settle(r *game.Room) {
	if m.over || !r.LockstepActive() {
		return
	}
	now := time.Now()
	// gone: left on purpose, connection closed, or silent too long. lost: gone without having left on purpose.
	var gone, lost [MaxPlayers]bool
	for i := range gone {
		gone[i] = m.left[i] || m.closed[i] || now.Sub(m.heard[i]) >= m.opts.Silence
		lost[i] = gone[i] && !m.left[i]
	}

	for i, refused := range m.refused {
		if refused {
			m.end(r, "refused", map[string]any{"slot": i})
			return
		}
	}
	if m.desync {
		m.end(r, "desync", map[string]any{"turn": m.desyncTurn})
		return
	}
	if a, b := m.reports[0], m.reports[1]; a != nil && b != nil {
		switch {
		case *a == *b:
			m.finish(r, a)
		case a.winner == b.winner && a.turn == b.turn && a.lost == b.lost:
			// The same story, but the two states differ: a desync after the last comparison.
			m.end(r, "desync", map[string]any{"turn": a.turn})
		default:
			m.end(r, "disputed", nil)
		}
		return
	}
	for i, rep := range m.reports {
		if rep == nil {
			continue
		}
		other := 1 - i
		if m.surrendered[other] && gone[other] {
			m.finish(r, rep) // the player who gave up will send no report
			return
		}
		// A game that has come back may be far behind: it is waited for as long as catching up may take, counted
		// from its return, because the other report may be much older than that.
		since, wait := m.reportedAt, m.opts.ReportWait
		if back := m.returnedAt[other]; !back.IsZero() {
			wait = m.opts.SyncTimeout
			if back.After(since) {
				since = back
			}
		}
		if !gone[i] && !gone[other] && now.Sub(since) >= wait {
			m.end(r, "disputed", nil) // one game is over and the other plays on
			return
		}
	}
	// Where the seat is held, somebody lost or silent ends nothing: the missing player may come back (D-01).
	if m.holds {
		m.settleHeld(r, now)
		return
	}
	// A break at the server's end silences both players at almost the same moment, and a check may fall between the
	// two. So while one is lost to silence and the other has been quiet for half as long, far longer than a living
	// game ever is, wait until the other one speaks or is lost as well.
	for i := range lost {
		other := 1 - i
		if lost[i] && !m.closed[i] && !gone[other] && now.Sub(m.heard[other]) >= m.opts.Silence/2 {
			return
		}
	}
	switch {
	case lost[0] && lost[1]:
		m.end(r, "dropped", map[string]any{"slot": -1})
	// A lost player who had given up is waited for no longer than it takes the other game to report.
	case lost[0] && !(m.surrendered[0] && !gone[1]):
		m.end(r, "dropped", map[string]any{"slot": 0})
	case lost[1] && !(m.surrendered[1] && !gone[0]):
		m.end(r, "dropped", map[string]any{"slot": 1})
	case len(r.Players()) == 0:
		m.end(r, "abandoned", nil) // nobody is there to be told
	}
}

// settleHeld is the rest of settle where the seats are held: a player who left while the match was frozen, and a
// match that nobody is in.
func (m *match) settleHeld(r *game.Room, now time.Time) {
	for i := range m.left {
		other := 1 - i
		// The surrender of a player who left has not stood in a turn: the clock stands. The other one has to be
		// there to be told; if not, this is looked at again when they come back.
		if !m.left[i] || m.surrendered[i] || m.left[other] || m.closed[other] || now.Sub(m.leftAt[i]) < leaveWait {
			continue
		}
		if rep := m.reports[other]; rep != nil {
			m.finish(r, rep)
		} else {
			m.forfeit(r, i, false)
		}
		return
	}
	// Nobody there: every seat is dropped or left.
	var last time.Time
	for i := range m.left {
		if !m.left[i] && !m.closed[i] {
			return
		}
		at := m.droppedAt[i]
		if m.left[i] {
			at = m.leftAt[i]
		}
		if at.After(last) {
			last = at
		}
	}
	if len(r.Players()) == 0 && ((m.left[0] && m.left[1]) || now.Sub(last) >= m.opts.ReapAfter) {
		m.end(r, "abandoned", nil) // nobody is there to be told
	}
}

// forfeit ends the match against the player in this seat (D-02): the other one has won. claimed says that the
// winner ended it because this one stayed away; otherwise this one gave up.
func (m *match) forfeit(r *game.Room, seat int, claimed bool) {
	m.end(r, "forfeit", map[string]any{"slot": seat, "claimed": claimed})
}

func (m *match) finish(r *game.Room, rep *report) {
	m.end(r, "finished", map[string]any{"winner": rep.winner, "turns": rep.turn + 1, "lost": rep.lost})
}

// end stops the match, tells whoever is there and closes the room: at once when nobody is (a paused clock would
// hold it otherwise), and after CloseAfter when somebody is, so that nobody is put back into a lobby (D-13).
func (m *match) end(r *game.Room, reason string, more map[string]any) {
	m.over = true
	result := map[string]any{"reason": reason, "turns": r.LockstepTurn()}
	for key, value := range more {
		result[key] = value
	}
	r.Phase = "results" // the label the game reads as "after the match" (room.ts)
	r.StopLockstep(result)
	r.Server().Log().Info("match ended", "room", r.ID, "turn", result["turns"], "reason", reason)
	if len(r.Players()) == 0 {
		r.Close()
		return
	}
	m.publish(r)
	r.After(m.opts.CloseAfter, r.Close)
}

func within(v, low, high int64) bool { return v >= low && v <= high }
