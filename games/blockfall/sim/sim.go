// Package sim is the authoritative Blockfall simulation. It is mirrored
// exactly by games/blockfall/client/sim.js; testdata/vectors.json (generated
// with `go test ./games/blockfall/sim -update`) keeps the two in lock-step.
//
// Everything is integer and frame based (60 frames per second).
package sim

// Board geometry. Row 0 is the top; rows 0..3 are hidden above the visible field.
const (
	W           = 10
	H           = 24
	Hidden      = 4
	ReadyFrames = 120 // "3-2-1" before play starts
	NextShown   = 5
)

// Input bits (u32 rollback input).
const (
	InLeft    uint32 = 1
	InRight   uint32 = 2
	InSoft    uint32 = 4
	InHard    uint32 = 8
	InCW      uint32 = 16
	InCCW     uint32 = 32
	InHold    uint32 = 64
	InForfeit uint32 = 1 << 31
)

// Tuning (frames).
const (
	DAS        = 10
	ARR        = 2
	LockDelay  = 30
	MaxResets  = 15
	MaxGarbage = 8
	Garbage    = 8 // cell value of garbage
)

// Piece types 1..7: I O T S Z J L.
const (
	PI = 1 + iota
	PO
	PT
	PS
	PZ
	PJ
	PL
)

// Spawn shapes (rotation 0) as x,y pairs inside an n×n box.
var baseShapes = [8][8]int{
	{},
	{0, 1, 1, 1, 2, 1, 3, 1}, // I
	{1, 0, 2, 0, 1, 1, 2, 1}, // O
	{1, 0, 0, 1, 1, 1, 2, 1}, // T
	{1, 0, 2, 0, 0, 1, 1, 1}, // S
	{0, 0, 1, 0, 1, 1, 2, 1}, // Z
	{0, 0, 0, 1, 1, 1, 2, 1}, // J
	{2, 0, 0, 1, 1, 1, 2, 1}, // L
}
var boxSize = [8]int{0, 4, 4, 3, 3, 3, 3, 3}

// Shapes[type][rot] = 4 cells as x,y pairs.
var Shapes [8][4][8]int

func init() {
	for t := 1; t <= 7; t++ {
		Shapes[t][0] = baseShapes[t]
		for r := 1; r < 4; r++ {
			for i := 0; i < 4; i++ {
				x, y := Shapes[t][r-1][i*2], Shapes[t][r-1][i*2+1]
				if t == PO {
					Shapes[t][r][i*2], Shapes[t][r][i*2+1] = x, y
				} else {
					n := boxSize[t]
					Shapes[t][r][i*2], Shapes[t][r][i*2+1] = n-1-y, x
				}
			}
		}
	}
}

// Wall kicks (y up, as in the usual tables): [from][dir 0=cw 1=ccw][5 tests × x,y].
var kicksJLSTZ = [4][2][10]int{
	{{0, 0, -1, 0, -1, 1, 0, -2, -1, -2}, {0, 0, 1, 0, 1, 1, 0, -2, 1, -2}},
	{{0, 0, 1, 0, 1, -1, 0, 2, 1, 2}, {0, 0, 1, 0, 1, -1, 0, 2, 1, 2}},
	{{0, 0, 1, 0, 1, 1, 0, -2, 1, -2}, {0, 0, -1, 0, -1, 1, 0, -2, -1, -2}},
	{{0, 0, -1, 0, -1, -1, 0, 2, -1, 2}, {0, 0, -1, 0, -1, -1, 0, 2, -1, 2}},
}
var kicksI = [4][2][10]int{
	{{0, 0, -2, 0, 1, 0, -2, -1, 1, 2}, {0, 0, -1, 0, 2, 0, -1, 2, 2, -1}},
	{{0, 0, -1, 0, 2, 0, -1, 2, 2, -1}, {0, 0, 2, 0, -1, 0, 2, 1, -1, -2}},
	{{0, 0, 2, 0, -1, 0, 2, 1, -1, -2}, {0, 0, 1, 0, -2, 0, 1, -2, -2, 1}},
	{{0, 0, 1, 0, -2, 0, 1, -2, -2, 1}, {0, 0, -2, 0, 1, 0, -2, -1, 1, 2}},
}

var gravityTable = [20]int{48, 43, 38, 33, 28, 23, 18, 13, 8, 6, 5, 5, 5, 4, 4, 4, 3, 3, 3, 2}
var attackTable = [5]int{0, 0, 1, 2, 4}
var comboTable = [12]int{0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 5}
var scoreTable = [5]int{0, 100, 300, 500, 800}

// RNG is mulberry32.
type RNG struct{ S uint32 }

func (r *RNG) Next() uint32 {
	r.S += 0x6D2B79F5
	t := r.S
	t = (t ^ (t >> 15)) * (t | 1)
	t ^= t + (t^(t>>7))*(t|61)
	return t ^ (t >> 14)
}

// Board is one player's state.
type Board struct {
	Cells      [W * H]uint8
	Type, Rot  int
	X, Y       int
	Hold       int
	HoldUsed   bool
	Queue      []int
	Bag        RNG
	GarbageRNG RNG

	Gravity, Lock, Resets, LowestY int
	DasDir, Das, Arr               int
	Prev                           uint32

	Alive    bool
	Place    int // final placement (1 = winner), 0 while playing
	Incoming []int

	Lines, Score, Level, Combo int
	B2B                        bool
	Pieces, Sent, Received     int
	LastClear, LastClearFrame  int
	Target                     int
}

// Match is the whole simulation.
type Match struct {
	Frame   int
	Seed    uint32
	Players []*Board
	Alive   int
	Over    bool
	Winner  int // slot of winner, -1 if none
}

// New creates a match for n players with a seed. All players receive the
// same piece sequence; garbage holes differ per player.
func New(n int, seed uint32) *Match {
	m := &Match{Seed: seed, Alive: n, Winner: -1}
	for i := 0; i < n; i++ {
		b := &Board{Alive: true, Level: 1, Combo: -1, Target: i}
		b.Bag.S = seed
		b.GarbageRNG.S = seed ^ (uint32(i+1) * 0x9E3779B9)
		b.refill()
		b.spawn(b.pop())
		m.Players = append(m.Players, b)
	}
	return m
}

func (b *Board) refill() {
	for len(b.Queue) < 7 {
		bag := []int{1, 2, 3, 4, 5, 6, 7}
		for i := 6; i > 0; i-- {
			j := int(b.Bag.Next() % uint32(i+1))
			bag[i], bag[j] = bag[j], bag[i]
		}
		b.Queue = append(b.Queue, bag...)
	}
}

func (b *Board) pop() int {
	t := b.Queue[0]
	b.Queue = append(b.Queue[:0:0], b.Queue[1:]...)
	b.refill()
	return t
}

// Cell returns the cell at x,y (out of bounds = solid).
func (b *Board) Cell(x, y int) uint8 {
	if x < 0 || x >= W || y >= H {
		return 9
	}
	if y < 0 {
		return 0
	}
	return b.Cells[y*W+x]
}

func (b *Board) fits(t, r, x, y int) bool {
	s := &Shapes[t][r]
	for i := 0; i < 4; i++ {
		if b.Cell(x+s[i*2], y+s[i*2+1]) != 0 {
			return false
		}
	}
	return true
}

func (b *Board) spawn(t int) bool {
	b.Type, b.Rot, b.X, b.Y = t, 0, 3, 3
	b.Gravity, b.Lock, b.Resets, b.LowestY = 0, 0, 0, b.Y
	if !b.fits(t, 0, b.X, b.Y) {
		return false
	}
	return true
}

func (b *Board) touchedLock() {
	if b.Resets < MaxResets {
		b.Lock = 0
		b.Resets++
	}
}

func (b *Board) move(dx int) bool {
	if b.fits(b.Type, b.Rot, b.X+dx, b.Y) {
		b.X += dx
		b.touchedLock()
		return true
	}
	return false
}

func (b *Board) rotate(dir int) bool {
	if b.Type == PO {
		return false
	}
	to := (b.Rot + 1) & 3
	d := 0
	if dir < 0 {
		to = (b.Rot + 3) & 3
		d = 1
	}
	k := &kicksJLSTZ[b.Rot][d]
	if b.Type == PI {
		k = &kicksI[b.Rot][d]
	}
	for i := 0; i < 5; i++ {
		nx, ny := b.X+k[i*2], b.Y-k[i*2+1]
		if b.fits(b.Type, to, nx, ny) {
			b.X, b.Y, b.Rot = nx, ny, to
			b.touchedLock()
			return true
		}
	}
	return false
}

// GhostY returns the row the current piece would hard-drop to.
func (b *Board) GhostY() int {
	y := b.Y
	for b.fits(b.Type, b.Rot, b.X, y+1) {
		y++
	}
	return y
}

func (m *Match) kill(slot int) {
	b := m.Players[slot]
	if !b.Alive {
		return
	}
	b.Alive = false
	b.Place = m.Alive
	m.Alive--
	if (len(m.Players) > 1 && m.Alive <= 1) || m.Alive == 0 {
		m.Over = true
		for i, p := range m.Players {
			if p.Alive {
				p.Place = 1
				m.Winner = i
			}
		}
	}
}

// Step advances the match one frame with one input per player.
func (m *Match) Step(inputs []uint32) {
	if m.Over {
		return
	}
	m.Frame++
	if m.Frame <= ReadyFrames {
		for i, b := range m.Players {
			if i < len(inputs) {
				b.Prev = inputs[i] &^ InForfeit
				if inputs[i]&InForfeit != 0 {
					m.kill(i)
				}
			}
		}
		return
	}
	for i, b := range m.Players {
		if !b.Alive || m.Over {
			continue
		}
		var in uint32
		if i < len(inputs) {
			in = inputs[i]
		}
		if in&InForfeit != 0 {
			m.kill(i)
			continue
		}
		m.stepBoard(i, in)
	}
}

func (m *Match) stepBoard(slot int, in uint32) {
	b := m.Players[slot]
	pressed := in &^ b.Prev
	b.Prev = in

	if pressed&InHold != 0 && !b.HoldUsed {
		cur := b.Type
		next := b.Hold
		if next == 0 {
			next = b.pop()
		}
		b.Hold, b.HoldUsed = cur, true
		if !b.spawn(next) {
			m.kill(slot)
			return
		}
	}
	if pressed&InCW != 0 {
		b.rotate(1)
	}
	if pressed&InCCW != 0 {
		b.rotate(-1)
	}

	// Horizontal movement with DAS/ARR.
	if pressed&InLeft != 0 {
		b.move(-1)
		b.DasDir, b.Das, b.Arr = -1, 0, 0
	} else if pressed&InRight != 0 {
		b.move(1)
		b.DasDir, b.Das, b.Arr = 1, 0, 0
	} else {
		held := (b.DasDir == -1 && in&InLeft != 0) || (b.DasDir == 1 && in&InRight != 0)
		if !held {
			b.DasDir, b.Das, b.Arr = 0, 0, 0
			if in&InLeft != 0 {
				b.DasDir = -1
			} else if in&InRight != 0 {
				b.DasDir = 1
			}
		} else {
			b.Das++
			if b.Das >= DAS {
				if b.Das == DAS {
					b.move(b.DasDir)
					b.Arr = 0
				} else if b.Arr++; b.Arr >= ARR {
					b.move(b.DasDir)
					b.Arr = 0
				}
			}
		}
	}

	if pressed&InHard != 0 {
		gy := b.GhostY()
		b.Score += 2 * (gy - b.Y)
		b.Y = gy
		m.lock(slot)
		return
	}

	// Gravity and soft drop.
	fall := false
	if in&InSoft != 0 {
		fall = true
		b.Gravity = 0
	} else {
		b.Gravity++
		lvl := b.Level - 1
		if lvl > 19 {
			lvl = 19
		}
		if b.Gravity >= gravityTable[lvl] {
			b.Gravity = 0
			fall = true
		}
	}
	if fall && b.fits(b.Type, b.Rot, b.X, b.Y+1) {
		b.Y++
		if in&InSoft != 0 {
			b.Score++
		}
		if b.Y > b.LowestY {
			b.LowestY = b.Y
			b.Resets = 0
		}
		b.Lock = 0
	}
	if !b.fits(b.Type, b.Rot, b.X, b.Y+1) {
		b.Lock++
		if b.Lock >= LockDelay {
			m.lock(slot)
		}
	} else {
		b.Lock = 0
	}
}

func (m *Match) lock(slot int) {
	b := m.Players[slot]
	s := &Shapes[b.Type][b.Rot]
	for i := 0; i < 4; i++ {
		x, y := b.X+s[i*2], b.Y+s[i*2+1]
		if y >= 0 && y < H && x >= 0 && x < W {
			b.Cells[y*W+x] = uint8(b.Type)
		}
	}
	b.Pieces++
	b.HoldUsed = false

	// Clear full rows.
	cleared := 0
	for y := H - 1; y >= 0; {
		full := true
		for x := 0; x < W; x++ {
			if b.Cells[y*W+x] == 0 {
				full = false
				break
			}
		}
		if !full {
			y--
			continue
		}
		cleared++
		copy(b.Cells[W:(y+1)*W], b.Cells[0:y*W])
		for x := 0; x < W; x++ {
			b.Cells[x] = 0
		}
	}

	if cleared > 0 {
		b.Combo++
		attack := attackTable[cleared]
		if cleared == 4 {
			if b.B2B {
				attack++
			}
			b.B2B = true
		} else {
			b.B2B = false
		}
		c := b.Combo
		if c > 11 {
			c = 11
		}
		attack += comboTable[c]
		empty := true
		for _, v := range b.Cells {
			if v != 0 {
				empty = false
				break
			}
		}
		if empty {
			attack += 10
		}
		b.Lines += cleared
		b.Level = 1 + b.Lines/10
		b.Score += scoreTable[cleared]*b.Level + 50*b.Combo*b.Level
		b.LastClear, b.LastClearFrame = cleared, m.Frame

		// Cancel incoming garbage first, then send the rest.
		for attack > 0 && len(b.Incoming) > 0 {
			if b.Incoming[0] <= attack {
				attack -= b.Incoming[0]
				b.Incoming = b.Incoming[1:]
			} else {
				b.Incoming[0] -= attack
				attack = 0
			}
		}
		if attack > 0 {
			if t := m.nextTarget(slot); t >= 0 {
				m.Players[t].Incoming = append(m.Players[t].Incoming, attack)
				b.Sent += attack
			}
		}
	} else {
		b.Combo = -1
		if !m.applyGarbage(slot) {
			m.kill(slot)
			return
		}
	}

	if !b.spawn(b.pop()) {
		m.kill(slot)
	}
}

func (m *Match) nextTarget(slot int) int {
	b := m.Players[slot]
	n := len(m.Players)
	for i := 1; i <= n; i++ {
		t := (b.Target + i) % n
		if t != slot && m.Players[t].Alive {
			b.Target = t
			return t
		}
	}
	return -1
}

// applyGarbage raises up to MaxGarbage queued lines. Returns false on top-out.
func (m *Match) applyGarbage(slot int) bool {
	b := m.Players[slot]
	budget := MaxGarbage
	for budget > 0 && len(b.Incoming) > 0 {
		n := b.Incoming[0]
		if n > budget {
			n = budget
		}
		b.Incoming[0] -= n
		if b.Incoming[0] == 0 {
			b.Incoming = b.Incoming[1:]
		}
		budget -= n
		hole := int(b.GarbageRNG.Next() % W)
		for i := 0; i < n*W; i++ {
			if b.Cells[i] != 0 {
				return false
			}
		}
		copy(b.Cells[0:(H-n)*W], b.Cells[n*W:])
		for y := H - n; y < H; y++ {
			for x := 0; x < W; x++ {
				if x == hole {
					b.Cells[y*W+x] = 0
				} else {
					b.Cells[y*W+x] = Garbage
				}
			}
		}
		b.Received += n
	}
	return true
}

// IncomingTotal returns the queued garbage lines.
func (b *Board) IncomingTotal() int {
	t := 0
	for _, v := range b.Incoming {
		t += v
	}
	return t
}

// Hash is FNV-1a over the deterministic state (must match sim.js hash()).
func (m *Match) Hash() uint32 {
	h := uint32(2166136261)
	u := func(v uint32) {
		for i := 0; i < 4; i++ {
			h ^= v & 0xff
			h *= 16777619
			v >>= 8
		}
	}
	u(uint32(m.Frame))
	for _, b := range m.Players {
		for _, c := range b.Cells {
			h ^= uint32(c)
			h *= 16777619
		}
		alive := uint32(0)
		if b.Alive {
			alive = 1
		}
		u(alive)
		u(uint32(b.Type))
		u(uint32(b.Rot))
		u(uint32(int32(b.X)))
		u(uint32(int32(b.Y)))
		u(uint32(b.Hold))
		for i := 0; i < NextShown; i++ {
			u(uint32(b.Queue[i]))
		}
		u(uint32(b.IncomingTotal()))
		u(uint32(b.Lines))
		u(uint32(b.Score))
		u(uint32(b.Place))
	}
	return h
}
