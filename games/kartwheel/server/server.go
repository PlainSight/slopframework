// Package server is the Kartwheel game server: up to six racers per room
// (bots fill empty grid slots), server-authoritative physics with client
// prediction (Room.EnableInputQueue), 30 Hz snapshots, items, and Glicko-2
// ratings for races with two or more people.
package server

import (
	"errors"
	"math"
	"math/rand/v2"
	"sort"
	"time"

	"github.com/plainsight/slopframework/games/kartwheel/sim"
	"github.com/plainsight/slopframework/server/game"
	"github.com/plainsight/slopframework/server/rating"
	"github.com/plainsight/slopframework/server/store"
	"github.com/plainsight/slopframework/server/wire"
)

const (
	TickRate       = 60
	SnapshotEvery  = 2 // ticks (30 Hz)
	MaxRacers      = 6
	CountdownTicks = 3 * TickRate
	FinishGrace    = 20 * TickRate // after the first human finishes
	WindDown       = 6 * TickRate  // after every human has finished
	MaxRaceTicks   = 5 * 60 * TickRate
	BoxRespawn     = 2 * TickRate
	BouncerSpeed   = 40.0
	BouncerLife    = 4 * TickRate
	OilLife        = 30 * TickRate
)

// Race phases in the snapshot.
const (
	RaceCountdown = 0
	RaceOn        = 1
)

// Event kinds in the snapshot.
const (
	EvPickup = 1
	EvSpin   = 2
	EvUse    = 3
	EvFinish = 4
)

// New builds the Kartwheel server. cfg.DB is required.
func New(cfg game.Config) (*game.Server, error) {
	if cfg.Name == "" {
		cfg.Name = "kartwheel"
	}
	if cfg.DB == nil {
		return nil, errors.New("kartwheel: DB required")
	}
	if err := rating.Setup(cfg.DB); err != nil {
		return nil, err
	}
	srv := game.New(cfg)
	db := cfg.DB
	track := sim.DefaultTrack()
	srv.DefineRoom("race", MaxRacers, func() game.RoomHandler { return &race{db: db, track: track} })
	srv.HandleRPC("leaderboard", func(c *game.Call) (any, error) { return rating.Leaderboard(db, 20) })
	srv.HandleRPC("profile", func(c *game.Call) (any, error) { return rating.Profile(db, c.Session.PlayerID) })
	return srv, nil
}

// RacerInfo describes a grid slot (published in the room meta during a race).
type RacerInfo struct {
	Slot int    `json:"slot"`
	ID   string `json:"id"`
	Name string `json:"name"`
	Bot  bool   `json:"bot"`
}

// Result is published in the room meta after a race.
type Result struct {
	Players []ResultPlayer `json:"players"`
	Rated   bool           `json:"rated"`
}

// ResultPlayer is one finisher (ordered by place).
type ResultPlayer struct {
	RacerInfo
	Place  int     `json:"place"`
	TimeMS int     `json:"timeMs"` // 0 = did not finish
	Rating float64 `json:"rating"`
	Delta  float64 `json:"delta"`
}

type meta struct {
	game.LobbyMeta
	Racers []RacerInfo `json:"racers,omitempty"`
	Result *Result     `json:"result,omitempty"`
}

type racer struct {
	info    RacerInfo
	p       *game.Player // nil for bots (and people who left)
	bot     *sim.Bot
	kart    sim.Kart
	finishT int
	place   int
}

type object struct {
	kind   int
	x, z   float64
	hx, hz float64
	seg    int
	life   int
	owner  int
	age    int
}

type event struct{ kind, kart int }

type race struct {
	*game.Lobby
	db       *store.DB
	track    *sim.Track
	meta     meta
	running  bool
	tick     int
	racers   []*racer
	objects  []*object
	boxes    []int // respawn timer per item box (0 = present)
	events   []event
	firstT   int // tick the first human finished
	allDoneT int // tick the last human finished
	nextPl   int
	// encodeFinal is one last snapshot sent after the race ends.
	encodeFinal []byte
}

var botNames = []string{"Nimbus", "Sprocket", "Dusty", "Pepper", "Jinx", "Turbo Tom", "Marble", "Comet"}

func (g *race) Init(r *game.Room) {
	r.SetTickRate(TickRate)
	g.Lobby = game.NewLobby(game.LobbyConfig{
		MinPlayers:      1,
		ReadyCountdown:  3 * time.Second,
		AutoCountdown:   10 * time.Second,
		ResultsDuration: 8 * time.Second,
		OnStart:         g.start,
	}, &g.meta.LobbyMeta)
	g.Lobby.Init(r)
	r.Meta = &g.meta
	r.EnableInputQueue(game.InputConfig{Buffer: 2, Max: 10})
	r.EnableStateSync(SnapshotEvery, false, g.encode)
}

// BoxPos returns the position of item box i (rows of three across the road).
func BoxPos(t *sim.Track, i int) (float64, float64) {
	seg := t.BoxSegs[i/3]
	lat := float64(i%3-1) * 4.5
	return t.X[seg] + -t.TZ[seg]*lat, t.Z[seg] + t.TX[seg]*lat
}

func (g *race) start(r *game.Room) {
	g.racers = nil
	for i, p := range r.Players() {
		if i >= MaxRacers {
			break
		}
		g.racers = append(g.racers, &racer{p: p, info: RacerInfo{ID: p.ID, Name: p.Name}})
	}
	names := rand.Perm(len(botNames))
	for i := 0; len(g.racers) < MaxRacers; i++ {
		b := &sim.Bot{Skill: 0.25 + rand.Float64()*0.65, Aim: (rand.Float64() - 0.5) * 6}
		g.racers = append(g.racers, &racer{bot: b, info: RacerInfo{Name: botNames[names[i]], Bot: true}})
	}
	// Humans start at the back, bots in front: they have to work for it.
	order := rand.Perm(len(g.racers))
	sort.SliceStable(order, func(a, b int) bool { return g.racers[order[a]].bot != nil && g.racers[order[b]].bot == nil })
	grid := make([]*racer, len(g.racers))
	for slot, idx := range order {
		grid[slot] = g.racers[idx]
	}
	g.racers = grid
	g.meta.Racers = nil
	for slot, rc := range g.racers {
		rc.info.Slot = slot
		rc.kart = g.track.Grid(slot)
		g.meta.Racers = append(g.meta.Racers, rc.info)
	}
	g.objects = nil
	g.boxes = make([]int, len(g.track.BoxSegs)*3)
	g.events = nil
	g.tick, g.firstT, g.allDoneT, g.nextPl = 0, 0, 0, 1
	g.meta.Result = nil
	g.running = true
	r.ResetInputs()
}

func (g *race) OnLeave(r *game.Room, p *game.Player) {
	for _, rc := range g.racers {
		if rc.p == p {
			rc.p = nil
			if g.running && !rc.kart.Done {
				rc.bot = &sim.Bot{Skill: 0.5} // keep the kart moving
			}
		}
	}
	g.Lobby.OnLeave(r, p)
}

func (g *race) OnTick(r *game.Room, tick uint64) {
	g.Lobby.OnTick(r, tick)
	if !g.running {
		return
	}
	g.step(r)
}

func (g *race) step(r *game.Room) {
	t := g.track
	g.tick++
	racing := g.tick > CountdownTicks
	for i, rc := range g.racers {
		k := &rc.kart
		var in uint32
		switch {
		case rc.p != nil:
			in, _ = r.NextInput(rc.p)
		case rc.bot != nil:
			in = rc.bot.Input(k, t, racing)
		}
		wasDone := k.Done
		sim.Step(k, in, t, racing)
		if k.Fire != sim.ItemNone {
			g.launch(i, k)
			g.events = append(g.events, event{EvUse, i})
		}
		if k.Done && !wasDone {
			rc.finishT = g.tick - CountdownTicks
			rc.place = g.nextPl
			g.nextPl++
			g.events = append(g.events, event{EvFinish, i})
			if rc.p != nil && g.firstT == 0 {
				g.firstT = g.tick
			}
		}
	}
	if racing {
		g.pickups()
	}
	g.collide()
	g.updateObjects()

	humans, humansDone := 0, 0
	for _, rc := range g.racers {
		if rc.p != nil {
			humans++
			if rc.kart.Done {
				humansDone++
			}
		}
	}
	if humans > 0 && humans == humansDone && g.allDoneT == 0 {
		g.allDoneT = g.tick
	}
	switch {
	case humans == 0,
		g.allDoneT > 0 && g.tick-g.allDoneT > WindDown, // let close bots finish too
		g.firstT > 0 && g.tick-g.firstT > FinishGrace,
		g.tick > MaxRaceTicks:
		g.finish(r)
	}
}

func (g *race) launch(i int, k *sim.Kart) {
	o := &object{kind: k.Fire, owner: i, seg: k.Seg}
	switch k.Fire {
	case sim.ItemOil:
		o.x, o.z, o.life = k.X-k.HX*2.5, k.Z-k.HZ*2.5, OilLife
	case sim.ItemBouncer:
		o.x, o.z, o.hx, o.hz, o.life = k.X+k.HX*2.5, k.Z+k.HZ*2.5, k.HX, k.HZ, BouncerLife
	}
	g.objects = append(g.objects, o)
}

// Item odds depend on place: leaders get defensive items, stragglers get speed.
func (g *race) rollItem(place int) int {
	back := float64(place-1) / float64(MaxRacers-1) // 0 = leader, 1 = last
	turbo := 0.15 + 0.45*back
	oil := 0.5 - 0.4*back
	x := rand.Float64()
	switch {
	case x < turbo:
		return sim.ItemTurbo
	case x < turbo+oil:
		return sim.ItemOil
	default:
		return sim.ItemBouncer
	}
}

func (g *race) places() []int {
	type pr struct {
		i    int
		done bool
		fin  int
		prog float64
	}
	list := make([]pr, len(g.racers))
	for i, rc := range g.racers {
		list[i] = pr{i, rc.kart.Done, rc.finishT, rc.kart.Progress(g.track)}
	}
	sort.SliceStable(list, func(a, b int) bool {
		if list[a].done != list[b].done {
			return list[a].done
		}
		if list[a].done {
			return list[a].fin < list[b].fin
		}
		return list[a].prog > list[b].prog
	})
	out := make([]int, len(g.racers))
	for place, p := range list {
		out[p.i] = place + 1
	}
	return out
}

func (g *race) pickups() {
	var places []int
	for b := range g.boxes {
		if g.boxes[b] > 0 {
			g.boxes[b]--
			continue
		}
		bx, bz := BoxPos(g.track, b)
		for i, rc := range g.racers {
			k := &rc.kart
			if math.Hypot(k.X-bx, k.Z-bz) < 2.2 {
				g.boxes[b] = BoxRespawn
				if k.Item == sim.ItemNone && !k.Done {
					if places == nil {
						places = g.places()
					}
					k.Item = g.rollItem(places[i])
					g.events = append(g.events, event{EvPickup, i})
				}
				break
			}
		}
	}
}

func (g *race) collide() {
	minD := 2 * sim.KartRadius
	for i := 0; i < len(g.racers); i++ {
		for j := i + 1; j < len(g.racers); j++ {
			a, b := &g.racers[i].kart, &g.racers[j].kart
			dx, dz := b.X-a.X, b.Z-a.Z
			d := math.Hypot(dx, dz)
			if d >= minD || d < 1e-6 {
				continue
			}
			nx, nz := dx/d, dz/d
			push := (minD - d) / 2
			a.X -= nx * push
			a.Z -= nz * push
			b.X += nx * push
			b.Z += nz * push
			// Exchange the velocity along the contact normal (elastic-ish).
			va := a.VX*nx + a.VZ*nz
			vb := b.VX*nx + b.VZ*nz
			if va-vb > 0 {
				dv := (va - vb) * 0.8
				a.VX -= nx * dv
				a.VZ -= nz * dv
				b.VX += nx * dv
				b.VZ += nz * dv
			}
		}
	}
}

func (g *race) spin(i int) {
	k := &g.racers[i].kart
	if k.SpinT > 0 || k.Done {
		return
	}
	k.SpinT = sim.SpinFrames
	k.Drift, k.DriftT, k.BoostT = 0, 0, 0
	g.events = append(g.events, event{EvSpin, i})
}

func (g *race) updateObjects() {
	t := g.track
	keep := g.objects[:0]
	for _, o := range g.objects {
		o.life--
		o.age++
		if o.kind == sim.ItemBouncer {
			o.x += o.hx * BouncerSpeed * sim.DT
			o.z += o.hz * BouncerSpeed * sim.DT
			seg, _, lat := t.Locate(o.x, o.z, o.seg)
			o.seg = seg
			if lim := t.Edge - 0.8; math.Abs(lat) > lim {
				rx, rz := -t.TZ[seg], t.TX[seg]
				d := o.hx*rx + o.hz*rz
				if (d > 0) == (lat > 0) {
					o.hx -= 2 * d * rx
					o.hz -= 2 * d * rz
				}
				over := math.Abs(lat) - lim
				if lat > 0 {
					o.x, o.z = o.x-rx*over, o.z-rz*over
				} else {
					o.x, o.z = o.x+rx*over, o.z+rz*over
				}
			}
		}
		hit := false
		for i, rc := range g.racers {
			if i == o.owner && o.age < 30 {
				continue
			}
			k := &rc.kart
			r := 1.7
			if o.kind == sim.ItemBouncer {
				r = 2.0
			}
			if math.Hypot(k.X-o.x, k.Z-o.z) < r {
				g.spin(i)
				hit = true
				break
			}
		}
		if !hit && o.life > 0 {
			keep = append(keep, o)
		}
	}
	g.objects = keep
}

func (g *race) finish(r *game.Room) {
	if !g.running {
		return
	}
	g.running = false
	places := g.places()
	res := &Result{}
	for i, rc := range g.racers {
		pl := ResultPlayer{RacerInfo: rc.info, Place: places[i]}
		if rc.kart.Done {
			pl.TimeMS = rc.finishT * 1000 / TickRate
		}
		res.Players = append(res.Players, pl)
	}
	sort.Slice(res.Players, func(a, b int) bool { return res.Players[a].Place < res.Players[b].Place })
	var entries []rating.Entry
	var idx []int
	seen := map[string]bool{}
	for i, p := range res.Players {
		if !p.Bot && !seen[p.ID] {
			seen[p.ID] = true
			entries = append(entries, rating.Entry{ID: p.ID, Name: p.Name, Place: p.Place})
			idx = append(idx, i)
		}
	}
	if len(entries) >= 2 {
		changes, err := rating.Record(g.db, entries)
		if err != nil {
			r.Server().Log().Error("record race", "err", err)
		} else {
			res.Rated = true
			for n, c := range changes {
				res.Players[idx[n]].Rating, res.Players[idx[n]].Delta = c.Rating, c.Delta
			}
		}
	}
	g.encodeFinal = g.encode() // one last snapshot so clients see the final standings
	g.meta.Result = res
	g.meta.Racers = nil
	g.Lobby.Finish(r)
}

// encode writes the snapshot payload (see client/net.js decodeSnapshot).
func (g *race) encode() []byte {
	if !g.running {
		if b := g.encodeFinal; b != nil {
			g.encodeFinal = nil
			return b
		}
		return nil
	}
	places := g.places()
	w := wire.NewWriter(64 + len(g.racers)*80)
	phase := RaceCountdown
	if g.tick > CountdownTicks {
		phase = RaceOn
	}
	w.U8(uint8(phase))
	w.U32(uint32(g.tick))
	w.U8(uint8(len(g.racers)))
	for i, rc := range g.racers {
		k := &rc.kart
		w.F64(k.X)
		w.F64(k.Z)
		w.F64(k.VX)
		w.F64(k.VZ)
		w.F64(k.HX)
		w.F64(k.HZ)
		w.U16(uint16(k.Seg))
		w.F64(k.Lat)
		w.U8(uint8(k.Lap))
		w.U8(uint8(k.CP))
		w.I8(int8(k.Drift))
		w.U16(uint16(k.DriftT))
		w.U8(uint8(k.BoostT))
		w.U8(uint8(k.SpinT))
		w.U8(uint8(k.Item))
		w.U32(k.Prev)
		var flags uint8
		if k.Done {
			flags |= 1
		}
		if k.Off {
			flags |= 2
		}
		w.U8(flags)
		w.U8(uint8(places[i]))
		w.U32(uint32(rc.finishT))
	}
	w.U8(uint8(len(g.objects)))
	for _, o := range g.objects {
		w.U8(uint8(o.kind))
		w.F32(float32(o.x))
		w.F32(float32(o.z))
	}
	var boxes uint32
	for i, b := range g.boxes {
		if b == 0 {
			boxes |= 1 << i
		}
	}
	w.U32(boxes)
	w.U8(uint8(len(g.events)))
	for _, e := range g.events {
		w.U8(uint8(e.kind))
		w.U8(uint8(e.kart))
	}
	g.events = g.events[:0]
	return w.B
}
