package game

import "github.com/plainsight/slopframework/server/wire"

// Input queues for server-authoritative games with client-side prediction.
//
// Each client numbers its inputs (one per simulation tick) and streams them
// with OpInput, repeating the last few for loss tolerance. The room's OnTick
// takes exactly one input per player per tick with NextInput, so the server
// applies the same inputs, in the same order, as the client predicted with.
// Before every SNAPSHOT each player gets OpInputAck with the sequence number
// of the last input applied; the client rewinds its own entity to the
// snapshot and replays the inputs after that number.
//
//	r.SetTickRate(60)
//	r.EnableInputQueue(game.InputConfig{})
//	r.EnableStateSync(3, false, encode)
//	// OnTick:
//	for _, p := range r.Players() { in, _ := r.NextInput(p); applyInput(p, in) }
//
// Wire format (client -> server): OpInput, u32 firstSeq, u8 n, n x VarU input.

// InputConfig tunes the per-player input queues.
type InputConfig struct {
	// Buffer is how many inputs to hold back before applying the first one
	// (absorbs jitter). Default 1.
	Buffer int
	// Max is the queue depth above which old inputs are skipped so a client
	// that runs fast (or bursts after a stall) doesn't drift behind. Default 8.
	Max int
}

type inputQueue struct {
	cfg     InputConfig
	players map[*Player]*playerInputs
}

type playerInputs struct {
	inputs  map[uint32]uint32
	next    uint32 // next sequence number to apply
	newest  uint32
	started bool
	last    uint32 // last applied input (repeated when starved)
	ack     uint32 // sequence number of the last applied input
	stats   InputStats
}

// InputStats counts queue events for a player (for debugging overlays).
type InputStats struct {
	Applied, Starved, Skipped uint64
}

// EnableInputQueue starts accepting OpInput streams from players.
func (r *Room) EnableInputQueue(cfg InputConfig) {
	if cfg.Buffer <= 0 {
		cfg.Buffer = 1
	}
	if cfg.Max <= cfg.Buffer {
		cfg.Max = cfg.Buffer + 7
	}
	r.iq = &inputQueue{cfg: cfg, players: map[*Player]*playerInputs{}}
}

// NextInput returns the input to apply for p this tick. ok is false when no
// new input was available (the previous input is repeated). Call it once per
// player per tick.
func (r *Room) NextInput(p *Player) (input uint32, ok bool) {
	if r.iq == nil {
		return 0, false
	}
	q := r.iq.players[p]
	if q == nil || !q.started {
		return 0, false
	}
	if int(q.newest)-int(q.next) >= r.iq.cfg.Max {
		skip := q.newest - uint32(r.iq.cfg.Buffer) - q.next
		for i := uint32(0); i < skip; i++ {
			delete(q.inputs, q.next+i)
		}
		q.next += skip
		q.stats.Skipped += uint64(skip)
	}
	in, have := q.inputs[q.next]
	if !have {
		q.stats.Starved++
		return q.last, false
	}
	delete(q.inputs, q.next)
	q.last, q.ack = in, q.next
	q.next++
	q.stats.Applied++
	return in, true
}

// InputAck is the sequence number of p's last applied input.
func (r *Room) InputAck(p *Player) uint32 {
	if r.iq == nil || r.iq.players[p] == nil {
		return 0
	}
	return r.iq.players[p].ack
}

// InputStats returns p's queue counters.
func (r *Room) InputStats(p *Player) InputStats {
	if r.iq == nil || r.iq.players[p] == nil {
		return InputStats{}
	}
	return r.iq.players[p].stats
}

// ResetInputs forgets all queued inputs (e.g. between races). Clients keep
// numbering from where they were; the queue restarts at the next input seen.
func (r *Room) ResetInputs() {
	if r.iq != nil {
		r.iq.players = map[*Player]*playerInputs{}
	}
}

func (iq *inputQueue) receive(p *Player, b []byte) {
	if p.Spectator {
		return
	}
	rd := wire.NewReader(b)
	first := rd.U32()
	n := int(rd.U8())
	q := iq.players[p]
	if q == nil {
		q = &playerInputs{inputs: map[uint32]uint32{}}
		iq.players[p] = q
	}
	for i := 0; i < n; i++ {
		in := uint32(rd.VarU())
		if rd.Err() != nil {
			return
		}
		seq := first + uint32(i)
		if q.started && int32(seq-q.next) < 0 {
			continue // already applied or skipped
		}
		if int32(seq-q.newest) > 64 && q.started {
			continue // absurdly far ahead
		}
		if _, dup := q.inputs[seq]; !dup {
			q.inputs[seq] = in
		}
		if !q.started || int32(seq-q.newest) > 0 {
			q.newest = seq
		}
	}
	if !q.started {
		// Start once Buffer inputs are queued, at the oldest one we hold.
		if len(q.inputs) >= iq.cfg.Buffer {
			oldest := q.newest
			for s := range q.inputs {
				if int32(s-oldest) < 0 {
					oldest = s
				}
			}
			q.next = oldest
			q.ack = oldest - 1
			q.started = true
		}
	}
}

func (iq *inputQueue) sendAck(p *Player) {
	q := iq.players[p]
	if q == nil || !q.started {
		return
	}
	w := wire.NewWriter(5)
	w.U8(wire.OpInputAck)
	w.U32(q.ack)
	p.Session.SendBinary(w.B)
}
