// Package sim is the deterministic Brawlbit simulation: integer-only so the
// Go server and the JS client (client/sim.js, a line-by-line mirror) produce
// identical states from identical inputs. Positions are in 1/256 pixel.
// Cross-language test vectors (testdata/vectors.json) keep the two in step.
package sim

// FX is the fixed-point scale (sub-pixels per pixel).
const FX = 256

// Input bits.
const (
	InLeft    = 1
	InRight   = 2
	InUp      = 4
	InDown    = 8
	InLight   = 16
	InHeavy   = 32
	InForfeit = 1 << 31
)

// Stage and timing.
const (
	StageL      = 20 * FX
	StageR      = 492 * FX
	MaxGap      = 280 * FX
	PushHalf    = 13 * FX
	Gravity     = 128
	Friction    = 48
	RoundFrames = 60 * 60
	IntroFrames = 90
	KOFrames    = 150
	WinsNeeded  = 2
	MaxRounds   = 5
	HistLen     = 24
	BufFrames   = 6
	ChargeTime  = 30 // frames a charge direction must be held
	ChargeGrace = 10 // frames a full charge survives after release
)

// Fighter states.
const (
	StIdle = iota
	StWalk
	StCrouch
	StJumpSquat
	StAir
	StLand
	StAttack
	StHit
	StBlock
	StKnock
	StDown
	StGetUp
	StKO
	StWin
)

// Match phases.
const (
	PhIntro = iota
	PhFight
	PhKO
	PhDone
)

// Attack kinds (how they must be blocked).
const (
	KindMid = iota
	KindLow
	KindOverhead
)

// Move ids.
const (
	MvStL = iota
	MvStH
	MvCrL
	MvCrH
	MvJL
	MvJH
	MvSpark
	MvRise
	MvDash
	MvQuake
	NumMoves
)

// Move is frame data. Boxes are in pixels relative to the fighter's feet,
// x measured forward.
type Move struct {
	Startup, Active, Recovery  int
	Damage, Hitstun, Blockstun int
	X0, X1, Y0, Y1             int
	Kind                       int
	Knockdown                  bool
	Push                       int // knockback speed, FX/frame
	Invuln                     int // invulnerable through this move frame
	MoveVX                     int // forward speed while active
	Proj                       bool
	ProjSpeed, ProjLife        int
	ProjY0, ProjY1             int
}

// Moves is the shared move table.
var Moves = [NumMoves]Move{
	MvStL:   {Startup: 4, Active: 3, Recovery: 7, Damage: 40, Hitstun: 13, Blockstun: 9, X0: 10, X1: 38, Y0: 46, Y1: 58, Push: 384},
	MvStH:   {Startup: 8, Active: 4, Recovery: 17, Damage: 85, Hitstun: 19, Blockstun: 13, X0: 12, X1: 46, Y0: 40, Y1: 56, Push: 640},
	MvCrL:   {Startup: 5, Active: 3, Recovery: 8, Damage: 35, Hitstun: 12, Blockstun: 8, X0: 10, X1: 38, Y0: 14, Y1: 26, Kind: KindLow, Push: 320},
	MvCrH:   {Startup: 9, Active: 4, Recovery: 22, Damage: 75, Hitstun: 20, Blockstun: 12, X0: 8, X1: 50, Y0: 0, Y1: 12, Kind: KindLow, Knockdown: true, Push: 512},
	MvJL:    {Startup: 4, Active: 8, Recovery: 4, Damage: 45, Hitstun: 14, Blockstun: 9, X0: 6, X1: 30, Y0: 20, Y1: 40, Kind: KindOverhead, Push: 320},
	MvJH:    {Startup: 7, Active: 6, Recovery: 6, Damage: 80, Hitstun: 17, Blockstun: 12, X0: 8, X1: 40, Y0: 10, Y1: 34, Kind: KindOverhead, Push: 512},
	MvSpark: {Startup: 13, Active: 1, Recovery: 28, Damage: 70, Hitstun: 18, Blockstun: 14, Proj: true, ProjSpeed: 1024, ProjLife: 140, ProjY0: 38, ProjY1: 52, Push: 512},
	MvRise:  {Startup: 3, Active: 9, Recovery: 28, Damage: 110, Hitstun: 24, Blockstun: 16, X0: 4, X1: 28, Y0: 20, Y1: 84, Knockdown: true, Invuln: 6, Push: 448},
	MvDash:  {Startup: 8, Active: 12, Recovery: 18, Damage: 80, Hitstun: 18, Blockstun: 12, X0: 8, X1: 40, Y0: 30, Y1: 50, MoveVX: 1280, Push: 640},
	MvQuake: {Startup: 16, Active: 1, Recovery: 26, Damage: 90, Hitstun: 20, Blockstun: 14, Kind: KindLow, Knockdown: true, Proj: true, ProjSpeed: 640, ProjLife: 70, ProjY0: 0, ProjY1: 14, Push: 512},
}

// Char is a character's stats.
type Char struct {
	Name           string
	Walk, Back     int // FX/frame
	JumpVY, JumpVX int
	Health, Power  int // Power: damage percent
	Special        int // move id of the character's special
	SpecialIn      int // how the special is input: InQCF, InHCF or InChargeBF
}

// Special input kinds. The universal uppercut (MvRise) is always a down-up
// charge; there are no dragon-punch (6-2-3) motions.
const (
	InQCF      = iota // quarter circle forward: 2 3 6
	InHCF             // half circle forward: 4 (1) 2 (3) 6
	InChargeBF        // hold back, then forward
)

// Chars is the roster.
var Chars = []Char{
	{Name: "Rook", Walk: 448, Back: 352, JumpVY: 2432, JumpVX: 704, Health: 1000, Power: 100, Special: MvSpark, SpecialIn: InQCF},
	{Name: "Vex", Walk: 576, Back: 448, JumpVY: 2560, JumpVX: 832, Health: 900, Power: 92, Special: MvDash, SpecialIn: InChargeBF},
	{Name: "Mallet", Walk: 320, Back: 256, JumpVY: 2240, JumpVX: 576, Health: 1150, Power: 118, Special: MvQuake, SpecialIn: InHCF},
}

// Fighter is one player's state.
type Fighter struct {
	Char            int
	X, Y, VX, VY    int
	Facing          int // 1 = right, -1 = left
	State, SFrame   int // state and frames spent in it
	Move, MFrame    int // current attack (-1 none) and its frame
	MoveHit         bool
	Health          int
	Stun            int          // hit/block/down/land frames left
	Combo, ComboDmg int          // hits taken in the current combo
	Hist            [HistLen]int // numpad directions (relative to facing), ring
	HistPos         int
	Prev            int // previous input (edge detection)
	Buf, BufT       int // buffered button and frames left
	ChgB, ChgBG     int // back charge: frames held, grace frames left after release
	ChgD, ChgDG     int // down charge: frames held, grace frames left after release
}

// Projectile belongs to one player.
type Projectile struct {
	Active      bool
	X, VX, Life int
	Move        int
}

// Match is the whole simulation state.
type Match struct {
	Frame      int
	Phase      int
	PhaseT     int
	Round      int
	Timer      int
	Hitstop    int
	Wins       [2]int
	Winner     int // match winner: -1 none, 0/1, 2 draw
	RoundWin   int // last round: -1 none, 0/1, 2 draw
	F          [2]Fighter
	P          [2]Projectile
	Events     int // bit flags for this frame (client effects): 1 hit, 2 block, 4 ko, 8 heavy
	HitX, HitY int // where the last hit landed (px)
}

// New starts a match with the given characters.
func New(c0, c1 int) *Match {
	m := &Match{Winner: -1, RoundWin: -1}
	m.F[0].Char = clampChar(c0)
	m.F[1].Char = clampChar(c1)
	m.startRound()
	return m
}

func clampChar(c int) int {
	if c < 0 || c >= len(Chars) {
		return 0
	}
	return c
}

func (m *Match) startRound() {
	m.Round++
	m.Phase, m.PhaseT = PhIntro, 0
	m.Timer = RoundFrames
	m.Hitstop = 0
	for i := 0; i < 2; i++ {
		f := &m.F[i]
		ch := f.Char
		*f = Fighter{Char: ch, Move: -1, Health: Chars[ch].Health}
		f.X = 200 * FX
		f.Facing = 1
		if i == 1 {
			f.X = 312 * FX
			f.Facing = -1
		}
		m.P[i] = Projectile{}
	}
}

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

func sign(v int) int {
	if v < 0 {
		return -1
	}
	if v > 0 {
		return 1
	}
	return 0
}

// numpad returns the numpad direction of input relative to facing (5 = neutral).
func numpad(in, facing int) int {
	h := 0
	if in&InLeft != 0 {
		h--
	}
	if in&InRight != 0 {
		h++
	}
	h *= facing
	v := 0
	if in&InDown != 0 {
		v = -1
	} else if in&InUp != 0 {
		v = 1
	}
	return 5 + h + v*3
}

// motion reports whether the directions seq appear in order within the last
// `window` frames of history, the last one within the last 4 frames.
func (f *Fighter) motion(seq []int, window int) bool {
	k := len(seq) - 1
	for age := 0; age < window && k >= 0; age++ {
		d := f.Hist[(f.HistPos-1-age+HistLen*2)%HistLen]
		if d == seq[k] || (k == len(seq)-1 && seq[k] == 6 && d == 9) {
			if k == len(seq)-1 && age > 4 {
				return false
			}
			k--
		}
	}
	return k < 0
}

var motionQCF = []int{2, 3, 6}
var motionHCF = []int{4, 2, 6}

// charge advances a charge counter: held counts up, and a full charge that is
// released keeps a short grace window so the release direction can follow.
func charge(held bool, n, g *int) {
	if held {
		*n++
		*g = 0
		return
	}
	if *n >= ChargeTime {
		*g = ChargeGrace
	} else if *g > 0 {
		*g--
	}
	*n = 0
}

func (f *Fighter) chargedB() bool { return f.ChgB >= ChargeTime || f.ChgBG > 0 }
func (f *Fighter) chargedD() bool { return f.ChgD >= ChargeTime || f.ChgDG > 0 }

// special picks the special move for a button press, or -1.
func (f *Fighter) special(ch *Char) int {
	cur := f.Hist[(f.HistPos-1+HistLen)%HistLen]
	if f.chargedD() && cur >= 7 {
		return MvRise
	}
	switch ch.SpecialIn {
	case InQCF:
		if f.motion(motionQCF, 16) {
			return ch.Special
		}
	case InHCF:
		if f.motion(motionHCF, 20) {
			return ch.Special
		}
	case InChargeBF:
		if f.chargedB() && (cur == 6 || cur == 3) {
			return ch.Special
		}
	}
	return -1
}

func (f *Fighter) actionable() bool {
	switch f.State {
	case StIdle, StWalk, StCrouch:
		return true
	}
	return false
}

func (f *Fighter) setState(s int) {
	f.State, f.SFrame = s, 0
}

func (f *Fighter) startMove(mv int) {
	f.Move, f.MFrame, f.MoveHit = mv, 0, false
	if f.State != StAir {
		f.setState(StAttack)
		f.VX = 0
	}
}

// Step advances the match by one frame.
func (m *Match) Step(inputs []uint32) {
	var in [2]int
	for i := 0; i < 2 && i < len(inputs); i++ {
		in[i] = int(inputs[i] &^ InForfeit)
		if inputs[i]&InForfeit != 0 && m.Phase != PhDone {
			m.Winner = 1 - i
			m.Phase, m.PhaseT = PhDone, 0
		}
	}
	m.Frame++
	m.Events = 0
	if m.Phase == PhDone {
		m.PhaseT++
		return
	}
	// Record directions and buffer presses even during hitstop.
	for i := 0; i < 2; i++ {
		f := &m.F[i]
		d := numpad(in[i], f.Facing)
		f.Hist[f.HistPos] = d
		f.HistPos = (f.HistPos + 1) % HistLen
		charge(d == 1 || d == 4 || d == 7, &f.ChgB, &f.ChgBG)
		charge(d <= 3, &f.ChgD, &f.ChgDG)
		pressed := in[i] &^ f.Prev & (InLight | InHeavy)
		f.Prev = in[i]
		if pressed != 0 {
			f.Buf, f.BufT = pressed, BufFrames
		} else if f.BufT > 0 {
			f.BufT--
			if f.BufT == 0 {
				f.Buf = 0
			}
		}
	}
	if m.Hitstop > 0 {
		m.Hitstop--
		return
	}
	m.PhaseT++
	switch m.Phase {
	case PhIntro:
		if m.PhaseT >= IntroFrames {
			m.Phase, m.PhaseT = PhFight, 0
		}
	case PhFight:
		if m.Timer > 0 {
			m.Timer--
		}
	}
	canAct := m.Phase == PhFight
	for i := 0; i < 2; i++ {
		m.control(i, in[i], canAct)
	}
	for i := 0; i < 2; i++ {
		m.physics(i)
	}
	m.separate()
	m.projectiles()
	m.hits()
	m.roundLogic()
}

func (m *Match) control(i, in int, canAct bool) {
	f := &m.F[i]
	o := &m.F[1-i]
	ch := &Chars[f.Char]
	f.SFrame++
	if f.Move >= 0 {
		f.MFrame++
		mv := &Moves[f.Move]
		if mv.Proj && f.MFrame == mv.Startup && !m.P[i].Active {
			m.P[i] = Projectile{Active: true, X: f.X + 24*FX*f.Facing, VX: mv.ProjSpeed * f.Facing, Life: mv.ProjLife, Move: f.Move}
		}
		if mv.MoveVX != 0 {
			if f.MFrame > mv.Startup && f.MFrame <= mv.Startup+mv.Active {
				f.VX = mv.MoveVX * f.Facing
			} else {
				f.VX = 0
			}
		}
		if f.MFrame >= mv.Startup+mv.Active+mv.Recovery {
			f.Move = -1
			if f.State == StAttack {
				f.setState(StIdle)
			}
		}
	}
	switch f.State {
	case StHit, StBlock:
		f.Stun--
		if f.Stun <= 0 {
			f.setState(StIdle)
		}
	case StLand:
		f.Stun--
		if f.Stun <= 0 {
			f.setState(StIdle)
		}
	case StDown:
		f.Stun--
		if f.Stun <= 0 {
			if m.Phase == PhKO && f.Health <= 0 {
				f.setState(StKO)
			} else {
				f.setState(StGetUp)
				f.Stun = 14
			}
		}
	case StGetUp:
		f.Stun--
		if f.Stun <= 0 {
			f.setState(StIdle)
		}
	case StJumpSquat:
		// Down-charge, up, then the button a few frames late still uppercuts.
		if canAct && f.Buf != 0 && f.chargedD() {
			f.Buf, f.BufT = 0, 0
			f.startMove(MvRise)
			return
		}
		if f.SFrame >= 4 {
			dir := 0
			if in&InLeft != 0 {
				dir--
			}
			if in&InRight != 0 {
				dir++
			}
			f.VX = dir * ch.JumpVX
			f.VY = ch.JumpVY
			f.Y = 1
			f.setState(StAir)
		}
	case StAir:
		if canAct && f.Move < 0 && f.Buf != 0 {
			mv := MvJL
			if f.Buf&InHeavy != 0 {
				mv = MvJH
			}
			f.Buf, f.BufT = 0, 0
			f.startMove(mv)
		}
	}
	if f.State != StHit && f.State != StBlock && f.Combo > 0 && f.State != StKnock && f.State != StDown {
		f.Combo, f.ComboDmg = 0, 0
	}
	if m.Phase == PhKO && f.Health > 0 && f.actionable() && m.PhaseT > 50 {
		f.setState(StWin)
		f.VX = 0
		return
	}
	if !f.actionable() {
		return
	}
	// Neutral: face the opponent, then act.
	if o.X > f.X {
		f.Facing = 1
	} else if o.X < f.X {
		f.Facing = -1
	}
	if !canAct {
		f.VX = 0
		if f.State != StIdle {
			f.setState(StIdle)
		}
		return
	}
	if f.Buf != 0 {
		heavy := f.Buf&InHeavy != 0
		f.Buf, f.BufT = 0, 0
		sp := f.special(ch)
		if sp >= 0 && Moves[sp].Proj && m.P[i].Active {
			sp = -1
		}
		switch {
		case sp >= 0:
			f.startMove(sp)
		case in&InDown != 0 && heavy:
			f.startMove(MvCrH)
		case in&InDown != 0:
			f.startMove(MvCrL)
		case heavy:
			f.startMove(MvStH)
		default:
			f.startMove(MvStL)
		}
		return
	}
	if in&InUp != 0 {
		f.setState(StJumpSquat)
		f.VX = 0
		return
	}
	if in&InDown != 0 {
		if f.State != StCrouch {
			f.setState(StCrouch)
		}
		f.VX = 0
		return
	}
	dir := 0
	if in&InLeft != 0 {
		dir--
	}
	if in&InRight != 0 {
		dir++
	}
	if dir == 0 {
		f.VX = 0
		if f.State != StIdle {
			f.setState(StIdle)
		}
		return
	}
	if dir == f.Facing {
		f.VX = dir * ch.Walk
	} else {
		f.VX = dir * ch.Back
	}
	if f.State != StWalk {
		f.setState(StWalk)
	}
}

func (m *Match) physics(i int) {
	f := &m.F[i]
	f.X += f.VX
	if f.State == StAir || f.State == StKnock {
		f.Y += f.VY
		f.VY -= Gravity
		if f.Y <= 0 {
			f.Y, f.VY = 0, 0
			if f.State == StKnock {
				f.VX = 0
				f.setState(StDown)
				f.Stun = 40
			} else {
				f.VX = 0
				lag := 3
				if f.Move >= 0 {
					lag = 8
				}
				f.Move = -1
				f.setState(StLand)
				f.Stun = lag
			}
		}
	} else if f.State == StHit || f.State == StBlock || f.State == StDown {
		if f.VX > 0 {
			f.VX = max(0, f.VX-Friction)
		} else if f.VX < 0 {
			f.VX = min(0, f.VX+Friction)
		}
	}
	if f.X < StageL {
		f.X = StageL
	}
	if f.X > StageR {
		f.X = StageR
	}
}

// separate keeps the fighters from overlapping or walking off-screen.
func (m *Match) separate() {
	a, b := &m.F[0], &m.F[1]
	dx := b.X - a.X
	if abs(dx) > MaxGap {
		over := abs(dx) - MaxGap
		if dx > 0 {
			a.X += over / 2
			b.X -= over - over/2
		} else {
			a.X -= over / 2
			b.X += over - over/2
		}
	}
	if a.State == StDown || b.State == StDown || abs(a.Y-b.Y) > 60*FX {
		return
	}
	dx = b.X - a.X
	if abs(dx) >= PushHalf*2 {
		return
	}
	push := PushHalf*2 - abs(dx)
	dir := sign(dx)
	if dir == 0 {
		dir = 1
		if a.Facing < 0 {
			dir = -1
		}
	}
	a.X -= dir * (push / 2)
	b.X += dir * (push - push/2)
	for _, f := range []*Fighter{a, b} {
		if f.X < StageL {
			d := StageL - f.X
			a.X += d
			b.X += d
		}
		if f.X > StageR {
			d := f.X - StageR
			a.X -= d
			b.X -= d
		}
	}
}

// hurtbox returns the fighter's hurtbox in FX (x0, x1, y0, y1); ok=false when invulnerable.
func (f *Fighter) hurtbox() (int, int, int, int, bool) {
	if f.State == StDown || f.State == StGetUp || f.State == StKO || f.State == StKnock {
		return 0, 0, 0, 0, false
	}
	if f.Move >= 0 && Moves[f.Move].Invuln > 0 && f.MFrame <= Moves[f.Move].Invuln {
		return 0, 0, 0, 0, false
	}
	top := 72
	if f.State == StCrouch || (f.Move == MvCrL || f.Move == MvCrH) {
		top = 46
	}
	bottom := 0
	if f.State == StAir {
		bottom, top = 8, 68
	}
	return f.X - 11*FX, f.X + 11*FX, f.Y + bottom*FX, f.Y + top*FX, true
}

func overlap(a0, a1, b0, b1 int) bool { return a0 < b1 && b0 < a1 }

// attackBox returns the active hitbox of fighter i in FX, ok=false if none.
func (m *Match) attackBox(i int) (int, int, int, int, bool) {
	f := &m.F[i]
	if f.Move < 0 || f.MoveHit {
		return 0, 0, 0, 0, false
	}
	mv := &Moves[f.Move]
	if mv.Proj || f.MFrame <= mv.Startup || f.MFrame > mv.Startup+mv.Active {
		return 0, 0, 0, 0, false
	}
	x0, x1 := f.X+mv.X0*FX*f.Facing, f.X+mv.X1*FX*f.Facing
	if x0 > x1 {
		x0, x1 = x1, x0
	}
	return x0, x1, f.Y + mv.Y0*FX, f.Y + mv.Y1*FX, true
}

// blocking reports whether defender d blocks an attack of kind from direction dir (attacker side).
func (m *Match) blocking(d int, kind int, attackerX int, in int) bool {
	f := &m.F[d]
	if !(f.actionable() || f.State == StBlock) || f.Y > 0 {
		return false
	}
	away := InLeft
	if attackerX < f.X {
		away = InRight
	}
	if f.Prev&away == 0 {
		return false
	}
	crouch := f.Prev&InDown != 0
	switch kind {
	case KindLow:
		return crouch
	case KindOverhead:
		return !crouch
	}
	return true
}

type hitInfo struct {
	ok        bool
	move      int
	attackerX int
	facing    int
	x, y      int
}

func (m *Match) projectiles() {
	a, b := &m.P[0], &m.P[1]
	if a.Active && b.Active && abs(a.X-b.X) < 16*FX && Moves[a.Move].ProjY0 < Moves[b.Move].ProjY1 && Moves[b.Move].ProjY0 < Moves[a.Move].ProjY1 {
		a.Active, b.Active = false, false
		m.Events |= 2
		m.HitX, m.HitY = (a.X+b.X)/2/FX, 40
	}
	for i := 0; i < 2; i++ {
		p := &m.P[i]
		if !p.Active {
			continue
		}
		p.X += p.VX
		p.Life--
		if p.Life <= 0 || p.X < StageL-40*FX || p.X > StageR+40*FX {
			p.Active = false
		}
	}
}

func (m *Match) hits() {
	var hit [2]hitInfo
	for i := 0; i < 2; i++ {
		d := &m.F[1-i]
		hx0, hx1, hy0, hy1, vulnerable := d.hurtbox()
		if !vulnerable {
			continue
		}
		if x0, x1, y0, y1, ok := m.attackBox(i); ok && overlap(x0, x1, hx0, hx1) && overlap(y0, y1, hy0, hy1) {
			hit[1-i] = hitInfo{true, m.F[i].Move, m.F[i].X, m.F[i].Facing, (max(x0, hx0) + min(x1, hx1)) / 2 / FX, (max(y0, hy0) + min(y1, hy1)) / 2 / FX}
			m.F[i].MoveHit = true
			continue
		}
		p := &m.P[i]
		if p.Active {
			mv := &Moves[p.Move]
			px0, px1 := p.X-8*FX, p.X+8*FX
			if overlap(px0, px1, hx0, hx1) && overlap(mv.ProjY0*FX, mv.ProjY1*FX, hy0, hy1) {
				hit[1-i] = hitInfo{true, p.Move, p.X - p.VX*4, sign(p.VX), p.X / FX, (mv.ProjY0 + mv.ProjY1) / 2}
				p.Active = false
			}
		}
	}
	for d := 0; d < 2; d++ {
		h := hit[d]
		if !h.ok {
			continue
		}
		m.applyHit(d, h)
	}
}

func (m *Match) applyHit(d int, h hitInfo) {
	f := &m.F[d]
	a := &m.F[1-d]
	mv := &Moves[h.move]
	m.HitX, m.HitY = h.x, h.y
	if m.blocking(d, mv.Kind, h.attackerX, f.Prev) {
		f.setState(StBlock)
		f.Move = -1
		f.Stun = mv.Blockstun
		f.VX = h.facing * mv.Push / 2
		m.Events |= 2
		if m.Hitstop < 5 {
			m.Hitstop = 5
		}
		return
	}
	scale := max(40, 100-10*f.Combo)
	dmg := mv.Damage * Chars[a.Char].Power / 100 * scale / 100
	f.Health -= dmg
	f.Combo++
	f.ComboDmg += dmg
	f.Move = -1
	m.Events |= 1
	stop := 8
	if mv.Damage >= 75 {
		m.Events |= 8
		stop = 11
	}
	if m.Hitstop < stop {
		m.Hitstop = stop
	}
	if mv.Knockdown || f.Health <= 0 || f.State == StAir {
		f.setState(StKnock)
		f.VX = h.facing * 640
		f.VY = 1600
		if f.Y <= 0 {
			f.Y = 1
		}
	} else {
		f.setState(StHit)
		f.Stun = mv.Hitstun
		f.VX = h.facing * mv.Push
	}
	// Push the attacker back when the defender is cornered.
	if (f.X <= StageL+2*FX || f.X >= StageR-2*FX) && a.State != StAir && !mv.Proj {
		a.X -= h.facing * mv.Push * 6
	}
	if f.Health <= 0 {
		f.Health = 0
	}
}

func (m *Match) roundLogic() {
	switch m.Phase {
	case PhFight:
		k0, k1 := m.F[0].Health <= 0, m.F[1].Health <= 0
		timeUp := m.Timer == 0
		if !k0 && !k1 && !timeUp {
			return
		}
		switch {
		case k0 && k1:
			m.RoundWin = 2
		case k1:
			m.RoundWin = 0
		case k0:
			m.RoundWin = 1
		default:
			// Time over: higher health fraction wins.
			r0 := m.F[0].Health * 1000 / Chars[m.F[0].Char].Health
			r1 := m.F[1].Health * 1000 / Chars[m.F[1].Char].Health
			switch {
			case r0 > r1:
				m.RoundWin = 0
			case r1 > r0:
				m.RoundWin = 1
			default:
				m.RoundWin = 2
			}
		}
		if m.RoundWin < 2 {
			m.Wins[m.RoundWin]++
		}
		m.Phase, m.PhaseT = PhKO, 0
		m.Events |= 4
	case PhKO:
		if m.PhaseT < KOFrames {
			return
		}
		switch {
		case m.Wins[0] >= WinsNeeded:
			m.Winner = 0
		case m.Wins[1] >= WinsNeeded:
			m.Winner = 1
		case m.Round >= MaxRounds:
			m.Winner = 2
			if m.Wins[0] > m.Wins[1] {
				m.Winner = 0
			} else if m.Wins[1] > m.Wins[0] {
				m.Winner = 1
			}
		}
		if m.Winner >= 0 {
			m.Phase, m.PhaseT = PhDone, 0
			return
		}
		m.startRound()
	}
}

// Over reports whether the match has finished.
func (m *Match) Over() bool { return m.Phase == PhDone }

// Hash is an FNV-1a checksum of the full state (mirrored in sim.js).
func (m *Match) Hash() uint32 {
	h := uint32(2166136261)
	mix := func(v int) {
		u := uint32(int32(v))
		for k := 0; k < 4; k++ {
			h ^= u & 0xff
			h *= 16777619
			u >>= 8
		}
	}
	b := func(v bool) int {
		if v {
			return 1
		}
		return 0
	}
	mix(m.Frame)
	mix(m.Phase)
	mix(m.PhaseT)
	mix(m.Round)
	mix(m.Timer)
	mix(m.Hitstop)
	mix(m.Wins[0])
	mix(m.Wins[1])
	mix(m.Winner)
	mix(m.RoundWin)
	for i := 0; i < 2; i++ {
		f := &m.F[i]
		for _, v := range []int{f.Char, f.X, f.Y, f.VX, f.VY, f.Facing, f.State, f.SFrame, f.Move, f.MFrame, b(f.MoveHit), f.Health, f.Stun, f.Combo, f.ComboDmg, f.HistPos, f.Prev, f.Buf, f.BufT, f.ChgB, f.ChgBG, f.ChgD, f.ChgDG} {
			mix(v)
		}
		for _, d := range f.Hist {
			mix(d)
		}
		p := &m.P[i]
		mix(b(p.Active))
		mix(p.X)
		mix(p.VX)
		mix(p.Life)
		mix(p.Move)
	}
	return h
}
