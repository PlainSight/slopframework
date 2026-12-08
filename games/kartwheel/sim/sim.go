// Package sim is Kartwheel's shared kart physics: the track and the
// per-kart step that both the server (authoritative) and the client
// (prediction) run. games/kartwheel/client/sim.js mirrors it line by line.
//
// Only + - * / and sqrt are used (no sin/cos), so Go and JS produce the
// same numbers. Items, bots and kart-vs-kart contact live in the server.
package sim

import "math"

// Input bits.
const (
	InLeft  uint32 = 1
	InRight uint32 = 2
	InGas   uint32 = 4
	InBrake uint32 = 8
	InDrift uint32 = 16
	InItem  uint32 = 32
)

// Items.
const (
	ItemNone    = 0
	ItemTurbo   = 1 // instant boost
	ItemOil     = 2 // dropped behind; spins whoever drives over it
	ItemBouncer = 3 // thrown forward, bounces off walls, spins on contact
	NumItems    = 3
)

// Physics constants (metres, seconds; one step = 1/60 s).
const (
	DT          = 1.0 / 60
	Accel       = 17.0
	BoostAccel  = 40.0
	MaxSpeed    = 24.0
	BoostSpeed  = 34.0
	OffMaxSpeed = 11.0
	Brake       = 32.0
	ReverseMax  = 7.0
	TurnRate    = 2.3
	Grip        = 0.80 // lateral velocity kept per step
	DriftGrip   = 0.93
	Laps        = 3
	SpinFrames  = 70
	MiniTurbo1  = 50 // drift frames for a short boost
	MiniTurbo2  = 110
	KartRadius  = 1.1
)

// Pad is a boost pad covering segments [Seg, Seg+Len) at lateral offset Lat.
type Pad struct {
	Seg, Len int
	Lat      float64
}

// Track is a closed loop sampled into N segments.
type Track struct {
	N       int
	X, Z    []float64 // centre points
	TX, TZ  []float64 // unit direction from point i to i+1
	Len     []float64 // segment lengths
	HalfW   float64   // road half width
	Edge    float64   // wall distance from the centre
	Pads    []Pad
	BoxSegs []int // item box rows
	Total   float64
}

// Control points of the default course (x, z), driven in order.
var course = [][2]float64{
	{0, 0}, {0, -60}, {12, -100}, {48, -118}, {86, -104}, {100, -70}, {86, -38}, {56, -20},
	{58, 4}, {84, 22}, {112, 40}, {118, 80}, {92, 110}, {48, 116}, {10, 100}, {-8, 70},
	{-40, 60}, {-80, 74}, {-112, 56}, {-118, 16}, {-96, -12}, {-56, -8}, {-30, 20}, {-8, 30},
}

const subdiv = 12

// DefaultTrack builds the course.
func DefaultTrack() *Track {
	n := len(course)
	t := &Track{HalfW: 7, Edge: 13}
	for i := 0; i < n; i++ {
		p0, p1, p2, p3 := course[(i-1+n)%n], course[i], course[(i+1)%n], course[(i+2)%n]
		for s := 0; s < subdiv; s++ {
			u := float64(s) / subdiv
			t.X = append(t.X, catmull(p0[0], p1[0], p2[0], p3[0], u))
			t.Z = append(t.Z, catmull(p0[1], p1[1], p2[1], p3[1], u))
		}
	}
	t.N = len(t.X)
	t.TX = make([]float64, t.N)
	t.TZ = make([]float64, t.N)
	t.Len = make([]float64, t.N)
	for i := 0; i < t.N; i++ {
		j := (i + 1) % t.N
		dx, dz := t.X[j]-t.X[i], t.Z[j]-t.Z[i]
		l := math.Sqrt(dx*dx + dz*dz)
		t.TX[i], t.TZ[i], t.Len[i] = dx/l, dz/l, l
		t.Total += l
	}
	t.Pads = []Pad{{Seg: 30, Len: 3, Lat: 0}, {Seg: 100, Len: 3, Lat: -3.5}, {Seg: 160, Len: 3, Lat: 3.5}, {Seg: 236, Len: 3, Lat: 0}}
	t.BoxSegs = []int{60, 130, 200, 262}
	return t
}

func catmull(p0, p1, p2, p3, u float64) float64 {
	u2 := u * u
	u3 := u2 * u
	return 0.5 * ((2 * p1) + (p2-p0)*u + (2*p0-5*p1+4*p2-p3)*u2 + (3*p1-p0-3*p2+p3)*u3)
}

// Locate finds the segment nearest to (x, z), searching around hint.
// Returns the segment, the fraction along it, and the signed lateral
// offset (positive = right of the direction of travel).
func (t *Track) Locate(x, z float64, hint int) (seg int, frac, lat float64) {
	best := math.Inf(1)
	for d := -4; d <= 8; d++ {
		i := ((hint+d)%t.N + t.N) % t.N
		px, pz := x-t.X[i], z-t.Z[i]
		along := px*t.TX[i] + pz*t.TZ[i]
		f := along / t.Len[i]
		if f < 0 {
			f = 0
		} else if f > 1 {
			f = 1
		}
		side := px*(-t.TZ[i]) + pz*t.TX[i]
		ex, ez := px-t.TX[i]*t.Len[i]*f, pz-t.TZ[i]*t.Len[i]*f
		dist := ex*ex + ez*ez
		if dist < best {
			best, seg, frac, lat = dist, i, f, side
		}
	}
	return
}

// LocateFull searches every segment (for spawning and recovery).
func (t *Track) LocateFull(x, z float64) int {
	best, seg := math.Inf(1), 0
	for i := 0; i < t.N; i++ {
		dx, dz := x-t.X[i], z-t.Z[i]
		if d := dx*dx + dz*dz; d < best {
			best, seg = d, i
		}
	}
	return seg
}

// Kart is one racer's physical state. Every field is part of the snapshot so
// a client can rewind its own kart and replay inputs.
type Kart struct {
	X, Z, VX, VZ, HX, HZ float64
	Seg                  int
	Lat                  float64
	Lap, CP              int // completed laps; checkpoint bits (1 = 1/3, 2 = 2/3)
	Drift                int // -1 left, 1 right, 0 none
	DriftT               int
	BoostT               int
	SpinT                int
	Item                 int
	Fire                 int // item launched this step (server spawns it)
	Prev                 uint32
	Done                 bool
	Off                  bool // on the grass
}

// Speed is the kart's speed along its heading (negative when reversing).
func (k *Kart) Speed() float64 { return k.VX*k.HX + k.VZ*k.HZ }

// Progress is a monotonically increasing race distance in segments.
func (k *Kart) Progress(t *Track) float64 {
	_, f, _ := t.Locate(k.X, k.Z, k.Seg)
	seg := k.Seg
	if k.CP == 0 && seg > t.N/2 {
		seg -= t.N // still behind the line (the grid, or reversed over it)
	}
	return float64(k.Lap*t.N+seg) + f
}

// Place a kart on the grid: slot 0 at the front.
func (t *Track) Grid(slot int) Kart {
	seg := t.N - 2 - (slot/2)*2
	lat := -3.0
	if slot%2 == 1 {
		lat = 3.0
	}
	rx, rz := -t.TZ[seg], t.TX[seg]
	k := Kart{X: t.X[seg] + rx*lat, Z: t.Z[seg] + rz*lat, HX: t.TX[seg], HZ: t.TZ[seg], Seg: seg, Lat: lat}
	return k
}

// rotate turns a unit vector by a small angle a (radians, positive = right)
// using a polynomial so Go and JS agree, then renormalizes.
func rotate(hx, hz, a float64) (float64, float64) {
	a2 := a * a
	c := 1 - a2/2 + a2*a2/24
	s := a - a2*a/6
	nx := hx*c - hz*s
	nz := hx*s + hz*c
	l := math.Sqrt(nx*nx + nz*nz)
	return nx / l, nz / l
}

// Step advances one kart by one tick. racing=false freezes control (countdown).
func Step(k *Kart, in uint32, t *Track, racing bool) {
	k.Fire = ItemNone
	if !racing || k.Done {
		if k.Done {
			in = InGas // coast through after the finish
		} else {
			in = 0
		}
	}
	pressed := in &^ k.Prev
	k.Prev = in
	steer := 0.0
	if in&InLeft != 0 {
		steer -= 1
	}
	if in&InRight != 0 {
		steer += 1
	}
	if k.SpinT > 0 {
		k.SpinT--
		steer, in, pressed = 0, 0, 0
		k.Drift, k.DriftT = 0, 0
	}

	fwd := k.VX*k.HX + k.VZ*k.HZ
	latV := k.VX*(-k.HZ) + k.VZ*k.HX

	// Items: the turbo is applied here (predictable); others are launched by the server.
	if pressed&InItem != 0 && k.Item != ItemNone {
		if k.Item == ItemTurbo {
			k.BoostT = 80
		} else {
			k.Fire = k.Item
		}
		k.Item = ItemNone
	}

	// Drifting: hold drift while steering at speed; release for a mini-turbo.
	if k.Drift == 0 && in&InDrift != 0 && pressed&InDrift != 0 && steer != 0 && fwd > 9 {
		if steer < 0 {
			k.Drift = -1
		} else {
			k.Drift = 1
		}
		k.DriftT = 0
	}
	if k.Drift != 0 {
		if in&InDrift == 0 || fwd < 6 {
			if k.DriftT >= MiniTurbo2 {
				k.BoostT = max(k.BoostT, 70)
			} else if k.DriftT >= MiniTurbo1 {
				k.BoostT = max(k.BoostT, 40)
			}
			k.Drift, k.DriftT = 0, 0
		} else {
			k.DriftT++
		}
	}

	// Steering scales with speed (no turning on the spot).
	sf := math.Abs(fwd) / 8
	if sf > 1 {
		sf = 1
	}
	turn := steer
	if k.Drift != 0 {
		turn = float64(k.Drift)*0.75 + steer*0.55
	}
	if fwd < 0 {
		turn = -turn
	}
	if turn != 0 && sf > 0 {
		k.HX, k.HZ = rotate(k.HX, k.HZ, turn*TurnRate*sf*DT)
	}

	// Throttle and brakes along the (new) heading.
	maxV := MaxSpeed
	acc := Accel
	if k.BoostT > 0 {
		k.BoostT--
		maxV, acc = BoostSpeed, BoostAccel
	} else if k.Off {
		maxV = OffMaxSpeed
	}
	switch {
	case k.BoostT > 0:
		fwd += acc * DT
	case in&InGas != 0 && in&InBrake == 0:
		fwd += acc * DT
	case in&InBrake != 0:
		if fwd > 0 {
			fwd -= Brake * DT
		} else {
			fwd -= Accel * 0.5 * DT
		}
	default:
		fwd *= 0.985
	}
	if k.SpinT > 0 {
		fwd *= 0.95
	}
	if fwd > maxV {
		fwd -= (fwd - maxV) * 0.08
		if k.BoostT > 0 && fwd > maxV {
			fwd = maxV
		}
	}
	if fwd < -ReverseMax {
		fwd = -ReverseMax
	}
	grip := Grip
	if k.Drift != 0 {
		grip = DriftGrip
	}
	latV *= grip
	k.VX = k.HX*fwd + (-k.HZ)*latV
	k.VZ = k.HZ*fwd + k.HX*latV
	k.X += k.VX * DT
	k.Z += k.VZ * DT

	// Track: grass slows, walls bounce.
	prevSeg := k.Seg
	seg, _, lat := t.Locate(k.X, k.Z, k.Seg)
	k.Seg, k.Lat = seg, lat
	k.Off = math.Abs(lat) > t.HalfW
	if math.Abs(lat) > t.Edge-KartRadius {
		lim := t.Edge - KartRadius
		push := lat - lim
		if lat < 0 {
			push = lat + lim
		}
		rx, rz := -t.TZ[seg], t.TX[seg]
		k.X -= rx * push
		k.Z -= rz * push
		vr := k.VX*rx + k.VZ*rz
		if (vr > 0 && lat > 0) || (vr < 0 && lat < 0) {
			k.VX -= rx * vr * 1.5
			k.VZ -= rz * vr * 1.5
			k.VX *= 0.9
			k.VZ *= 0.9
		}
		if lat > 0 {
			k.Lat = lim
		} else {
			k.Lat = -lim
		}
	}

	// Boost pads.
	for _, p := range t.Pads {
		d := (seg - p.Seg + t.N) % t.N
		if d < p.Len && math.Abs(lat-p.Lat) < 2.6 {
			k.BoostT = max(k.BoostT, 50)
		}
	}

	// Checkpoints and laps.
	third := t.N / 3
	if k.CP == 0 && seg >= third && seg < third+20 {
		k.CP = 1
	}
	if k.CP == 1 && seg >= 2*third && seg < 2*third+20 {
		k.CP = 3
	}
	if prevSeg >= t.N-10 && seg < 10 {
		if k.CP == 3 && !k.Done {
			k.Lap++
			k.CP = 0
			if k.Lap >= Laps {
				k.Done = true
			}
		}
	}
}
