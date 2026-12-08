package sim

import "math"

// Bot produces inputs that follow the racing line. aim is a lateral offset
// to drive at (varying it spreads bots across the road); skill in 0..1
// scales how far ahead it looks and how well it drifts.
type Bot struct {
	Aim   float64
	Skill float64
	drift int // drift direction while drifting
	slow  int // ticks spent nearly stopped
	back  int // ticks left reversing out of trouble
}

// Input for this tick. racing is false during the countdown: the bot holds
// the gas and does not count standing on the grid as being stuck.
func (b *Bot) Input(k *Kart, t *Track, racing bool) uint32 {
	if !racing {
		b.slow, b.back, b.drift = 0, 0, 0
		return InGas
	}
	look := 5 + int(b.Skill*1.5)
	i := (k.Seg + look) % t.N
	rx, rz := -t.TZ[i], t.TX[i]
	tx, tz := t.X[i]+rx*b.Aim, t.Z[i]+rz*b.Aim
	dx, dz := tx-k.X, tz-k.Z
	l := math.Sqrt(dx*dx + dz*dz)
	if l < 1e-6 {
		return InGas
	}
	dx, dz = dx/l, dz/l
	side := -k.HZ*dx + k.HX*dz // >0: target is to the right
	ahead := k.HX*dx + k.HZ*dz // cos of the angle to the target
	in := InGas
	if side > 0.04 {
		in |= InRight
	} else if side < -0.04 {
		in |= InLeft
	}
	// Stuck against a wall: back out with the wheels turned the other way.
	if k.Speed() < 2 && k.SpinT == 0 {
		b.slow++
	} else {
		b.slow = 0
	}
	if b.slow > 45 {
		b.back, b.slow = 40, 0
	}
	if b.back > 0 {
		b.back--
		in = InBrake
		if side > 0 {
			in |= InLeft
		} else {
			in |= InRight
		}
		return in
	}
	// Drift into sharp bends (skilled bots only), steering through with the target.
	j := (k.Seg + look + 6) % t.N
	bend := t.TX[i]*t.TZ[j] - t.TZ[i]*t.TX[j] // >0: the road turns right
	if b.drift == 0 && b.Skill > 0.4 && math.Abs(bend) > 0.3 && k.Speed() > 15 && k.Drift == 0 {
		if bend > 0 {
			b.drift = 1
		} else {
			b.drift = -1
		}
	}
	if b.drift != 0 {
		// Release when the bend straightens out or we're turning too far.
		if math.Abs(bend) < 0.12 || side*float64(b.drift) < -0.2 || k.Speed() < 8 {
			b.drift = 0
		} else {
			in |= InDrift
			if k.Drift == 0 {
				in &^= InLeft | InRight
				if b.drift > 0 {
					in |= InRight
				} else {
					in |= InLeft
				}
			}
		}
	}
	if ahead < 0 {
		in |= InBrake
		in &^= InGas
	}
	if k.Item != ItemNone && k.Item != ItemOil && ahead > 0.9 {
		in |= InItem
	}
	return in
}
