// Package rating implements Glicko-2 skill ratings, shared by game servers.
package rating

import "math"

const glickoScale = 173.7178
const glickoTau = 0.5

// Rating is a Glicko-2 rating on the familiar 1500 scale.
type Rating struct{ R, RD, Vol float64 }

// Default is the rating of a new player.
var Default = Rating{R: 1500, RD: 350, Vol: 0.06}

// Outcome is one game against an opponent: Score 1 win, 0.5 draw, 0 loss.
type Outcome struct {
	Opp   Rating
	Score float64
}

func gFn(phi float64) float64 { return 1 / math.Sqrt(1+3*phi*phi/(math.Pi*math.Pi)) }

// Update returns r after one rating period with the given games.
func Update(r Rating, games []Outcome) Rating {
	mu, phi := (r.R-1500)/glickoScale, r.RD/glickoScale
	if len(games) == 0 {
		phi = math.Min(math.Sqrt(phi*phi+r.Vol*r.Vol), 350/glickoScale)
		return Rating{r.R, phi * glickoScale, r.Vol}
	}
	var vInv, deltaSum float64
	for _, g := range games {
		muj, phij := (g.Opp.R-1500)/glickoScale, g.Opp.RD/glickoScale
		gj := gFn(phij)
		e := 1 / (1 + math.Exp(-gj*(mu-muj)))
		vInv += gj * gj * e * (1 - e)
		deltaSum += gj * (g.Score - e)
	}
	v := 1 / vInv
	delta := v * deltaSum
	a := math.Log(r.Vol * r.Vol)
	f := func(x float64) float64 {
		ex := math.Exp(x)
		return ex*(delta*delta-phi*phi-v-ex)/(2*math.Pow(phi*phi+v+ex, 2)) - (x-a)/(glickoTau*glickoTau)
	}
	A := a
	var B float64
	if delta*delta > phi*phi+v {
		B = math.Log(delta*delta - phi*phi - v)
	} else {
		k := 1.0
		for f(a-k*glickoTau) < 0 {
			k++
		}
		B = a - k*glickoTau
	}
	fA, fB := f(A), f(B)
	for i := 0; i < 100 && math.Abs(B-A) > 1e-6; i++ {
		C := A + (A-B)*fA/(fB-fA)
		fC := f(C)
		if fC*fB <= 0 {
			A, fA = B, fB
		} else {
			fA /= 2
		}
		B, fB = C, fC
	}
	vol := math.Exp(A / 2)
	phiStar := math.Sqrt(phi*phi + vol*vol)
	phiNew := 1 / math.Sqrt(1/(phiStar*phiStar)+1/v)
	muNew := mu + phiNew*phiNew*deltaSum
	return Rating{muNew*glickoScale + 1500, phiNew * glickoScale, vol}
}
