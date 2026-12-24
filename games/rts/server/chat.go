package server

// Chat and pings (MPX-04, MPX-05). Both travel as room messages and not in the turns, because chat has to work while
// no turns flow (D-07). The server takes them from a player who holds a seat while the match is running, and passes
// them to everybody in the room with the seat of the connection they came on: nobody can write as the other player.
//
// The rules of a text are those of cleanChat in packages/client/src/logic/chat.ts (change one, change the other),
// which says how the two edges of MPX-04, empty and too long, are settled. The game applies them again to what
// arrives. (Before Go 1.25 unicode.C left out the unassigned code points; a server built with such a Go passes them
// on and the game takes them out.) Of a player's messages, and of their pings, at most talkCount are read in any
// talkWindow, whether they can be passed on or not, and the rest are dropped without a word (D-18).
//
// Nothing anybody says is written to a log or a file. The last chatKept lines are held in memory for as long as
// the match runs, for a player who returns.

import (
	"encoding/json"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/plainsight/slopframework/server/game"
)

const (
	// maxTalkBytes is the longest message body that is read. 200 characters of 4 bytes each are well within it.
	maxTalkBytes = 2000
	// maxChatRunes is the longest line, in Unicode code points after cleaning.
	maxChatRunes = 200
	// talkCount of one kind from one player are read in any talkWindow.
	talkCount  = 5
	talkWindow = 5 * time.Second
	// chatKept is how many lines a returning player is given again.
	chatKept = 20
	// lastPlace is the last place of the largest map the game can have, 1024 tiles of 1024 units. The server does
	// not know which map is played; the game drops a place outside its own.
	lastPlace = 1024*1024 - 1
)

type chatLine struct {
	Slot int    `json:"slot"`
	Text string `json:"text"`
}

// talkTimes are when the last talkCount of one kind of one player were read, oldest first.
type talkTimes [talkCount]time.Time

func (t *talkTimes) free(now time.Time) bool { return now.Sub(t[0]) >= talkWindow }

func (t *talkTimes) take(now time.Time) {
	copy(t[:], t[1:])
	t[talkCount-1] = now
}

// talk is what the running match keeps about chat and pings, everything by lockstep seat.
type talk struct {
	chats, pings [MaxPlayers]talkTimes
	lines        []chatLine
}

// cleanChat takes out of a text what must not be shown and says whether what is left can be said.
func cleanChat(text string) (string, bool) {
	clean := strings.Map(func(c rune) rune {
		switch c {
		case '\t', '\n', '\v', '\f', '\r', '\u0085', '\u2028', '\u2029':
			return ' '
		}
		if unicode.Is(unicode.C, c) {
			return -1
		}
		return c
	}, strings.ReplaceAll(text, "\r\n", " "))
	clean = strings.TrimFunc(clean, func(c rune) bool { return unicode.Is(unicode.Zs, c) })
	length := utf8.RuneCountInString(clean)
	seen := strings.ContainsFunc(clean, func(c rune) bool { return !unseen(c) })
	return clean, seen && length <= maxChatRunes
}

// unseen says whether a character is drawn as nothing: a space, a filler, a variation selector or the Braille pattern
// without dots. A text of nothing but these would be an empty line with a name in front.
func unseen(c rune) bool {
	return c == '\u2800' || unicode.In(c, unicode.Zs, unicode.Other_Default_Ignorable_Code_Point, unicode.Variation_Selector)
}

// speaker is the seat of a player whose message can be passed on now, or -1.
func (m *match) speaker(r *game.Room, p *game.Player) int {
	seat := r.LockstepSlot(p) // -1 when no match is running
	if m.over || seat >= MaxPlayers {
		return -1
	}
	return seat
}

// chat passes a line on. What is over the limit is not even read.
func (m *match) chat(r *game.Room, p *game.Player, data json.RawMessage) {
	seat, now := m.speaker(r, p), time.Now()
	if seat < 0 || !m.talk.chats[seat].free(now) {
		return
	}
	m.talk.chats[seat].take(now)
	if len(data) > maxTalkBytes {
		return
	}
	var msg struct {
		Text *string `json:"text"`
	}
	if json.Unmarshal(data, &msg) != nil || msg.Text == nil {
		return
	}
	text, ok := cleanChat(*msg.Text)
	if !ok {
		return
	}
	line := chatLine{seat, text}
	m.talk.lines = append(m.talk.lines, line)
	if len(m.talk.lines) > chatKept {
		m.talk.lines = slices.Delete(m.talk.lines, 0, 1)
	}
	r.Broadcast("chat", line)
}

// ping passes on a place somebody points at, in the units of the simulation.
func (m *match) ping(r *game.Room, p *game.Player, data json.RawMessage) {
	seat, now := m.speaker(r, p), time.Now()
	if seat < 0 || !m.talk.pings[seat].free(now) {
		return
	}
	m.talk.pings[seat].take(now)
	if len(data) > maxTalkBytes {
		return
	}
	var msg struct {
		X *int64 `json:"x"`
		Y *int64 `json:"y"`
	}
	if json.Unmarshal(data, &msg) != nil || msg.X == nil || msg.Y == nil || !within(*msg.X, 0, lastPlace) || !within(*msg.Y, 0, lastPlace) {
		return
	}
	r.Broadcast("ping", map[string]any{"slot": seat, "x": *msg.X, "y": *msg.Y})
}

// sendChatLog gives a returned player the last lines again, in one message, oldest first.
func (m *match) sendChatLog(p *game.Player) {
	if len(m.talk.lines) > 0 {
		p.Session.SendEvent("chatLog", map[string]any{"lines": m.talk.lines})
	}
}
