# slopframework — Design

A small, dependency-light foundation for browser games that are largely written
with AI assistance ("vibe coded"). It provides:

* **`client/`** — a JavaScript library (raw WebGL2, no framework) for rendering,
  immediate-mode in-canvas UI, input, audio, identity and multiplayer networking.
* **`server/`** — a Go library for writing a game server that mirrors the client
  library's networking patterns, with SQLite persistence.
* **`identity/`** — one identity server shared by every game.
* **`games/`** — games built on the framework. The default game is **Blockfall**,
  a multiplayer falling-block versus game.
* **`deploy/`** — nginx config and shell scripts for a single VM.

## Decisions

| Topic | Decision |
|---|---|
| Server game logic | Two supported styles: **(a) authoritative** – the server owns the decisions and simulation (written in Go), and the client is "dumb" and only presents; **(d) relay** – the server only forwards and persists data. A game may write a mechanic in both languages only where it needs prediction or rollback, and must then be covered by cross-language test vectors. No WASM, no JS on the server. |
| Network modes | **RPC**, **state sync** (snapshots + interpolation), **rollback** (server-clocked input sync with client prediction), **relay**. A room can mix them. |
| Transport | WebSocket now, behind a transport interface. WebRTC DataChannels (client ↔ server, via pion) in phase 2. No P2P. |
| Wire format | JSON text frames for control/RPC/low-rate messages; binary frames for high-rate data (inputs, frames, snapshots). Shared `BinaryWriter/Reader` in JS and Go. |
| Identity | Long-lived HttpOnly device cookie = guest account. Optional claim with username + password. Password hashed on the client (PBKDF2-SHA256, WebCrypto) and again on the server (argon2id). The identity server issues short-lived Ed25519 JWTs (`aud` = game). Game servers verify offline. |
| Identity data | The identity server owns player id + display name only. All game data lives in each game's own SQLite database. |
| Trust | All games are trusted and share one origin. |
| Rooms | Match-based, in memory, one goroutine per room (actor model). |
| Directory | Static `games.json`, built from each game's `manifest.json` by the deploy script. Each game server exposes `/status` for live counts. |
| URL layout | One domain, everything under `/games/` so it can share a site: `/games/` directory, `/games/lib/slop/` client library, `/games/id/` identity, `/games/<name>/` static game, `/games/<name>/ws` + `/status` game server. Deployed as an nginx snippet included in an existing server block. Client code uses relative paths (`siteURL()`). |
| Deployment | One VM. `deploy/build.sh` produces `dist/`; scp/rsync it over; `deploy/start.sh` runs the binaries. nginx serves static files and proxies the rest. |
| SQLite | `modernc.org/sqlite` (pure Go), WAL, `user_version`-based migrations. |
| Rendering | Raw WebGL2. 2D sprite/shape batch (first class) + simple 3D renderer (meshes, instancing, fog, lambert) + fullscreen shader passes. |
| UI | Immediate mode, drawn in WebGL, themeable. The single DOM exception is a hidden `<input>` used for text entry (mobile keyboards, IME, paste, password managers). |
| Text | Runtime glyph atlas rasterised from any web font via an offscreen canvas. SDF fonts may come later. |
| Language | Plain ES modules with JSDoc types, checked by `tsc --checkJs` (`npm run typecheck`). No build step; the source files are the shipped files. |
| Inputs | Keyboard, mouse/pointer and gamepad in v1. Touch controls in v1.1. |
| Audio | Small WebAudio wrapper: buffers, procedural tones, volume groups; `ChipMusic` plays chiptune songs written as text patterns (pulse, triangle and noise voices through a soft low-pass), scheduled ahead of the audio clock, with cross-fades. |
| Go | 1.23+. Dependencies: `coder/websocket`, `modernc.org/sqlite`, `golang.org/x/crypto`. |
| Licence | MIT. JS library and Go module are versioned together. |

## Repository layout

```
client/            JS library (served at /games/lib/slop/)
  src/core         app scaffold, fixed-step loop, events
  src/gfx          WebGL helpers, 2D batch, 3D renderer, fonts, math
  src/ui           immediate-mode UI, theme, hidden text input, account widget
  src/input        keyboard / pointer / gamepad + action bindings
  src/audio        WebAudio wrapper, chiptune sequencer
  src/net          identity, connection, codec, state sync, prediction, rollback
  test/            node --test unit tests
server/            Go game-server library
  auth/            Ed25519 JWT sign/verify
  store/           SQLite open/migrate/KV helpers
  wire/            binary codec + protocol constants
  game/            server, sessions, rooms, RPC, rollback, state sync, input queues, lobby, relay
  rating/          Glicko-2 ratings and leaderboards
identity/          identity service (package) — cmd/identity is the binary
games/<name>/      blockfall, brawlbit, kartwheel, ironvale, thornwood, wildbound
  manifest.json
  client/          static game files
  sim/             Go simulation (authoritative) + test vectors
  server/          Go game server (package + main in cmd)
cmd/
  identity/        identity server binary
  <game>/          one server binary per game
  dev/             all-in-one local dev server (identity + games + static)
web/               directory page
deploy/            nginx config, build/deploy/start/stop scripts
docs/              this document, protocol reference
```

The Go code is a single module (`github.com/plainsight/slopframework`) so one
`go build ./...` / `go test ./...` covers everything.

## Identity

```
Browser ──cookie slop_sid──▶ /games/id/api/me        → {id, name, claimed} (creates guest if needed)
        ──POST────────────▶ /games/id/api/token     {aud:"blockfall"} → {token, exp}
        ──POST────────────▶ /games/id/api/claim     {username, hash}
        ──POST────────────▶ /games/id/api/login     {username, hash}
        ──POST────────────▶ /games/id/api/logout
        ──POST────────────▶ /games/id/api/rename    {name}
Game server ──GET─────────▶ /games/id/api/pubkey    → {alg:"EdDSA", key:<base64url>}
```

* The cookie holds a random 256-bit session secret. The database stores only its SHA-256.
  `HttpOnly; Secure (when served over https); SameSite=Lax; Max-Age=400 days`.
* POST endpoints require `Content-Type: application/json` and a same-origin `Origin`
  (CSRF protection).
* Client hash: `PBKDF2-SHA256(password, salt="slop:"+host+":"+lower(username), 200k iters, 32 bytes)`.
  Server: `argon2id(clientHash, random salt, t=2, m=64MiB, p=1)`.
* JWT claims: `sub` (player id), `name`, `aud` (game), `iat`, `exp` (15 min).
  The client sends it in the `hello` message after the socket opens (not in the URL).

## Wire protocol (v1)

Text frames are JSON objects with a `t` field.

| dir | message |
|---|---|
| c→s | `{t:"hello", token, v:1}` |
| s→c | `{t:"welcome", player:{id,name}, server:{name}, time}` |
| c→s | `{t:"rpc", id, m, a}` → s→c `{t:"res", id, ok, r}` / `{t:"res", id, ok:false, err}` |
| c→s | `{t:"msg", e, d}` — a room message |
| s→c | `{t:"evt", e, d}` — a server push event |
| c→s | `{t:"ping", c}` → s→c `{t:"pong", c, s}` (s = server unix ms) |

Binary frames start with an opcode byte. All integers are little-endian.

| op | dir | layout |
|---|---|---|
| `0x01` RELAY | c→s | `op, payload…` |
| `0x01` RELAY | s→c | `op, u8 fromSlot, payload…` |
| `0x10` RB_INPUT | c→s | `op, u32 firstFrame, u8 count, count × u32 input` (redundant window) |
| `0x11` RB_FRAME | s→c | `op, u32 frame, i16 slack, u8 n, n × u32 input` |
| `0x12` RB_HASH | s→c | `op, u32 frame, u32 hash` |
| `0x20` SNAPSHOT | s→c | `op, u32 tick, payload…` |
| `0x21` INPUT | c→s | `op, u32 firstSeq, u8 count, count × varu input` (redundant window) |
| `0x22` INPUT_ACK | s→c | `op, u32 lastAppliedSeq` (sent just before each SNAPSHOT) |
| `0x30` USER | both | `op, u16 type, payload…` |

Built-in RPCs: `room.create {kind, private}`, `room.join {code}`, `room.quick {kind}`,
`room.spectate {id}`, `room.leave`, `room.list {kind}`.
Built-in events: `room.update`, `room.left`, `rb.start`, `rb.end`, `ls.start`, `ls.end`, `ls.desync`.

Lockstep binary ops: `0x40 LS_CMD` (c→s, the rest of the frame is one command), `0x41 LS_TURN` (s→c: u32 turn, u8 n, n × (u8 slot, varuint len, bytes)), `0x42 LS_HASH` (c→s: u32 turn, u32 state hash).

## Networking modes

### RPC
`await client.rpc("leaderboard", {limit:20})`. Server: `srv.HandleRPC(name, fn)`
(runs on the session goroutine) or `room.HandleRPC(name, fn)` (runs on the room
goroutine, so game code never needs locks).

### State sync
The room calls `room.EnableStateSync(everyNTicks, encodeFn)`. Snapshots go to every
member (or only spectators). The client `SnapshotBuffer` keeps a time-ordered buffer
and samples it at `serverNow - interpDelay`, with an adaptive delay based on observed
jitter. Games provide `interpolate(a, b, t)` or use the nearest snapshot.

### Rollback (server-clocked)
The server never waits for a slow client:

1. The room starts a rollback session at frame 0 at a known server time (`rb.start`).
2. Each tick, the server finalises frame `f`. Each slot's input is the input it received
   for `f`; if none arrived, it repeats that slot's previous input. The server broadcasts
   `RB_FRAME` (the canonical inputs) and steps its own authoritative Go simulation.
3. Each `RB_FRAME` also tells the recipient its **slack**: how many frames ahead of `f`
   its newest input was. Clients steer their lead so slack sits around 2.
4. A client runs ahead of the server by ~RTT/2 + slack. It predicts remote inputs by
   repeating the last confirmed one. It keeps a confirmed state (advanced only by
   canonical frames) and re-simulates from it whenever new canonical frames arrive.
5. Every N frames the server sends `RB_HASH` of its state. The client compares it with its
   confirmed state to detect desyncs.
6. A disconnected slot gets the `FORFEIT` bit (1<<31) so every simulation removes
   that player deterministically.

Spectators (`RollbackConfig.Spectators`) receive the same `RB_FRAME`/`RB_HASH`
stream; one who joins mid-match gets the input history so far in `rb.start`
(`history`, run-length encoded) and fast-forwards through it a chunk per frame.
`RollbackSession` takes `inputDelay` (frames): each local input is scheduled
that many frames ahead, which trades a little latency for far fewer rollbacks.

The simulation contract for JS is `{init(params), step(state, inputs, frame), clone(state), hash(state)}`.
Inputs are `u32` bitmasks. Games with analog input pack them into the 32 bits.

### Prediction (state sync + input queue)
For server-authoritative games where each player controls one entity:

1. The room calls `EnableInputQueue(cfg)` and `EnableStateSync(...)`. The client
   numbers one input per 60 Hz tick and streams them (`INPUT`, with a few earlier
   ones repeated for loss) using `InputPredictor.push`, stepping its own entity
   with each input immediately.
2. Each server tick, `NextInput(p)` takes exactly one input per player. When
   none has arrived, the previous one is repeated. When a client gets too far
   ahead, old inputs are skipped. So the server applies the inputs in the
   client's order.
3. Before every snapshot each player gets `INPUT_ACK`: the last input applied.
   On a new snapshot the client resets its entity to the server's copy and
   `replay`s the inputs after the ack. `CorrectionSmoother` turns any
   remaining jump into a decaying visual offset.
4. Everything else in the snapshot is interpolated with `SnapshotBuffer`.

This needs the entity's step function in both Go and JS. It does not need
whole-game determinism: items, other players and collisions stay server-only
and simply arrive in snapshots.

### Lobby
`game.Lobby` (embed it in a room handler) implements lobby → playing →
results → lobby: a host, ready flags (`ready` message), a host `start`, a
countdown once everyone is ready, an optional auto-countdown in public rooms,
and a timed results phase. Its fields are published in the room meta
(`host`, `countdown`).

### Ratings
`server/rating` is Glicko-2 (checked against Glickman's worked example) with
SQLite storage: `Record(db, entries)` takes placings for any number of players
(pairwise outcomes), and `Leaderboard`/`Profile` read them back.

### Lockstep (command relay)
For simulations too large to snapshot or roll back (hundreds of units). The room
calls `room.StartLockstep(LockstepConfig{TurnEvery, Delay, HashEvery, Params})`.
The server never runs the game: every `TurnEvery` ticks it closes a turn, stamps
the commands received since the last one with that turn number and broadcasts
`LS_TURN` (empty turns too, as the clock). Clients run the shared deterministic
sim (`LockstepSession(client, sim, start)`), stepping turn `t` only once it has
arrived, and aim a little behind the server clock (`rtt/2 + bufferMs`) so they
rarely stall. A command therefore takes effect about one turn plus half an RTT
after it is sent, for both players at once.

* **Determinism**: integers only, no `Math.random`, iteration in id order. Every
  `HashEvery` turns players send `LS_HASH`; the server compares them and
  broadcasts `ls.desync` (games treat the match as unrated).
* **Observers**: the server keeps a compact log of the turns that carried
  commands (varuint turn delta, count, commands). A spectator who joins
  mid-match gets it in `ls.start` and fast-forwards through it with a time
  budget per frame (`catchingUp` is true meanwhile), then follows live turns.
  `logTurns` counts every turn so far; the log itself is empty until someone
  sends a command.
* **Leaving / surrender**: an empty command means "surrender"; the server
  injects one for a player who disconnects, so every client's sim ends the
  match the same way. Clients report the result and the room accepts it once
  the remaining players agree.
* **Dropped players** (`RejoinWindow`): a connection that closes (as opposed
  to an explicit `room.leave`) keeps the player's slot. The server stops
  finalising turns, so every client runs out of turns and freezes on the same
  tick, and broadcasts `ls.pause` {waiting: [{slot, name, state, until}]}.
  While a slot is held, the server's `welcome` carries `rejoin: roomId` for
  that player, and `GameClient` rejoins automatically (after a reconnect or a
  page reload). The rejoined player gets `ls.start` with the log and its old
  slot, fast-forwards, and sends the room message `ls.ready`; then, after a
  short countdown, `ls.resume` {startAt, resumeAt} moves the turn clock so
  turn N+1 follows turn N. If they don't return in time the server injects
  their surrender. A rejoiner that hasn't caught up within `SyncTimeout`
  doesn't hold the others up any longer. Handlers get `OnDrop` / `OnRejoin`
  (optional) instead of `OnLeave` for these.
* `LocalLockstep` runs the same sim offline (CPU games, the menu demo) with
  speed and pause.

### Relay
`room.EnableRelay()` forwards client binary `RELAY` payloads to the other members,
tagged with the sender's slot. For games that need no server logic.

## Blockfall

* 10×24 board (20 visible), 7 piece types, 7-bag randomiser (seeded `mulberry32`),
  wall kicks, hold, 5-piece preview, frame-based DAS/ARR/lock delay. All integer math.
* Versus with 2–8 players. Lines cleared send garbage (1→0, 2→1, 3→2, 4→4, +1 back-to-back,
  combo bonus). Garbage targets rotate through living opponents. Incoming garbage
  cancels outgoing attack first.
* The simulation is implemented in **Go** (`games/blockfall/sim`, authoritative) and **JS**
  (`games/blockfall/client/sim.js`, for prediction). `go test ./games/blockfall/sim -update`
  writes `testdata/vectors.json` (input sequences + per-frame hashes), which the JS
  tests replay.
* Modes used: RPC (lobby, leaderboard, account), rollback (match), state sync
  (spectators), sqlite (ratings via Glicko-2, match history).
* Presentation: 2D boards in front of a procedurally animated 3D environment that
  reacts to play.

## Fullscreen and pointer lock

`app.setFullscreen()` goes fullscreen and, in Chrome/Edge, takes a keyboard
lock so browser shortcuts reach the game. With `createApp({ pointerLock: true })`
(or `setFullscreen(true, { lockPointer: true })`) it also locks the mouse
pointer to the canvas: the system cursor is hidden and held still, so it never
reaches the top edge and Chrome's "exit fullscreen" button never appears.
`input.pointer` then moves by the mouse's movement (`movementX/Y`), kept inside
the canvas, with `pointer.locked` set, and the app draws a cursor there after
the UI (`app.cursor`, by default `drawArrowCursor`, a 2× pixel arrow; set it to
your own `(batch, x, y) => …` or null). If the browser drops the lock (Escape
without a keyboard lock, another window), the next click while fullscreen locks
it again; leaving fullscreen releases it. Edge-of-screen camera panning keeps
working because the virtual pointer stops at the canvas edges. Wildbound turns
it on.

## Pixel toolkit

`PixelView` is an off-screen canvas at a fixed low resolution (e.g. 384×216),
scaled to the screen by a whole number with nearest-neighbour filtering. Its
`Batch2D` draws hard-edged shapes and defaults to the built-in 5×7 bitmap
font (`font: 'pixel'`, sizes in multiples of 8; capitals, digits, punctuation,
arrows and · × — … ’). `pixelTheme` gives the UI
bevelled, hard-shadow widgets; Brawlbit scales that theme to the view's pixel
size so menus and the game share one pixel grid.

## Brawlbit

* 1v1 at 60 fps. Integer fixed-point simulation (1/256 px) mirrored in
  `games/brawlbit/sim` and `client/sim.js`, checked by vectors.
* Three original fighters (Rook, Vex, Mallet) with light and heavy normals in
  standing, crouching and air versions, one special each (Rook: quarter
  circle, Vex: back-forward charge, Mallet: half circle), and a rising
  uppercut on a down-up charge that is invulnerable at startup. No
  dragon-punch motions: they are unreliable on a keyboard. Also buffering, hitstop,
  high/low/overhead blocking, combo damage scaling, best of three rounds.
* Rollback with input delay 2, spectators with catch-up, ratings. Offline:
  versus CPU (three levels), local versus and training (dummy modes, hitboxes,
  frame data).
* Fighters are drawn procedurally from pose tables at the view resolution.

## Kartwheel

* Up to six karts. Bots fill empty slots and take over the kart of anyone who
  leaves. Three laps of a Catmull-Rom track with kerbs, barriers, boost pads
  and item boxes.
* Kart physics (`games/kartwheel/sim`, mirrored in `client/sim.js`) uses only
  + − × ÷ and √: steering rotates the heading with a polynomial instead of
  sin/cos, so Go and JS agree bit for bit and prediction replays exactly.
* Server-only: items (turbo, oil slick, bouncer, with odds weighted by place),
  kart contact, placings, bots, ratings (with two or more people).
* Client: `MeshBuilder` geometry, chase camera, predicted own kart, interpolated
  others, offline time trial.

## Ironvale

* Modes: 1v1 (room kind `match`), 2v2 (`team`) and free-for-all for 3–4
  players (`ffa`). Two players get a point-symmetric 64×64 map; three or four
  get an 80×80 map that mirrors one quadrant across both axes, a base in each
  corner. Maps are generated from the seed (rock blobs, ore fields, flux vents,
  expansion sites). 20 sim ticks/s, one lockstep turn per 2 ticks.
* Teams are sim params (`teams[slot]`; FFA puts everyone on their own team).
  2v2 teammates start on the same side. Allies can't hit each other and share
  vision. A player with no buildings left, or who surrenders, is eliminated and
  their remaining units and buildings are destroyed; the match ends when one
  team is left. Placings: the winning team first, then by when each team was
  knocked out.
* The sim (`games/ironvale/client/sim.js`) is integer-only: positions in 1/256
  tiles, `Math.trunc` division, integer square roots, no trigonometry. Movement
  uses cached Dijkstra flow fields per goal plus a spatial hash for separation.
* Races: **Forge** (armoured; the Rigger stays until a building is done, and
  another can resume it) and **Bloom** (regenerates; the Grub morphs into the
  building). Each has a worker, a basic unit, a raider, a siege unit and a
  flyer. Base infantry kill each other in about 12 s in a mirror fight
  (checked by a test).
* Two resources: ore (from nodes) and flux (from an extractor built on a vent),
  carried back to a main building. Supply comes from main buildings and
  depots/pods.
* Fog of war is client-side only (the full state is on every client, as in any
  lockstep game), with explored terrain and remembered buildings.
* Presentation is 2:1 isometric over the top-down sim grid (`render.js`). The
  ground plane (terrain, footprints, fog, shadows, selection rings, order marks)
  is drawn in flat tile space through `Batch2D.setTransform`; walls use the same
  trick with a vertical axis. Upright things (cliffs, crystals, buildings, units)
  are sorted back to front by ground depth. Units are pixel-art creature sprites
  painted in code at load time (`sprites.js`: one sheet per team colour, two
  facings mirrored to four, idle/walk/attack frames);
  `node games/ironvale/tools/sprites.mjs <dir>` exports the sheets as PNG.
  Picking projects back to the ground, with units and buildings hit-tested by
  their upright screen shapes.
* Commands are small binary messages (`cmd.js`); the server validates only
  their size. The CPU (`ai.js`) issues the same commands as a player.
* A player whose connection drops has 60 s to come back (reconnect or reload
  the page); the match pauses for everyone meanwhile, and the client blocks
  orders while paused.
* Server: lobby with race (and, in 2v2, team) picks, `StartLockstep` with a
  random seed. The server never decides who won: every client reports
  `{winner, places}` from its own sim, and the room accepts it once all
  remaining players agree (disagreement means "disputed", unrated). Ratings
  are Glicko-2 by placing; in 2v2 teammates are not rated against each other
  (`rating.Entry.Team`). All modes share one leaderboard.

## Thornwood

* A 3v3 lane battler (room kinds `duel` 1v1, `team2` 2v2, `team3` 3v3). Every
  match has six heroes: bots take any place without a person. Bots run inside
  the deterministic sim (`botThink` every 4 ticks), so they behave the same
  on every client and need no extra network traffic. A player who leaves hands
  their hero to a bot, and a team with no people left loses.
* The map is fixed and point-symmetric (96×96 tiles, `map.js`): three lanes,
  a river on the diagonal, five towers per lane, a core and a fountain (the
  shop) per side, and neutral camps (spiders, gnomes, mushroom folk, and a
  moss dragon on each side of the river). Towers are protected while the
  previous tier stands; the core opens once any of the team's tier-5 towers falls.
* The sim (`sim.js`) is integer-only like Ironvale's, in 1/128 tiles at 20
  ticks/s. Heroes path with A* (8 directions, string-pulled); creeps follow
  their lane's waypoints. Data (heroes, abilities, items, creeps, neutrals) is
  in `defs.js`. Abilities are built from a few kinds (nuke, line shot, area,
  nova, blink, dash, charge, buff, heal, shield, lingering zone), so a new
  hero is mostly data.
* Every hero has one skill shot (`A.LINE`): it flies straight towards the
  aimed point and, by its `hit` field, pierces every enemy in its path or acts
  on the first one it meets: `pull` (drags it to the caster), `blast` (bursts
  over an area), `sleep` (a stun), `knock` (hurls it further along) or `jump`
  (the caster steps to it). Pulls and knock-backs are forced movement
  (`e.knock`) that slides along trees and stuns until the unit lands. With the
  cursor on an enemy, the client aims at its feet.
* Items: 10 basic items and 6 recipes made from them. Buying a recipe uses
  the parts the hero carries and buys the missing ones; selling returns half.
* Models (`models.js`): one `Model` base class holds a list of parts
  (low-poly primitives on bones) and draws them as instances through
  `Renderer3D`. `Humanoid` adds the shared rig and walk, attack, cast and
  death poses; each hero, creep and neutral is a subclass that only dresses
  the rig (`dress()`), with optional pose tweaks (`extraPose`). Spiders and
  the dragon are their own `Model` subclasses.
* Rendering (`render.js`): an orthographic camera at a 48° pitch, rotated so
  each team's base is at the bottom of the screen. Terrain (`terrain.js`) is a
  faceted height field for the renderer only: the river bed sinks under a
  translucent water sheet (units wade in it), the forest rolls into low hills
  that rise with distance from open ground, and lanes and bases stay level. The
  sim stays flat 2D, so pathing is unchanged. Ground picking ray-marches the
  height field. The sun casts shadows (`Renderer3D.enableShadows`: one depth
  map fitted around the visible ground each frame, texel-snapped, 3×3 PCF;
  `strength` and `blur` options lighten and widen it);
  it stays over the camera's left shoulder for both teams.
  Trees and decor are instanced and culled per frame, and trees between
  the camera and the player's hero are cut down to stumps. Fog of war is a mesh
  whose vertex alphas are rewritten each frame (`Mesh.updateColors`). Picking
  uses `Camera.ray`, and HUD bars use `Camera.project`.
* Server: the same lockstep relay and report-agreement as Ironvale, with hero
  and team picks in the lobby. Ratings by team, only when both teams have a person.
* Tutorial (`tutorial.js`): an offline match as Ashfeather with 14 steps
  (shop, learning an ability, moving, camera, last hits, the skill shot,
  towers, levels, enemy heroes, jungle, items, map). Each step is a tooltip
  panel pointing at a HUD element (rectangles the HUD records by name in
  `g.anchors`) or at a spot in the world (a light beam in the scene, or an arrow
  at the screen edge when it is off-screen), and finishes when its condition
  holds; reading steps pause the game. The sim's `params.tutorial` puts the
  enemy team in `s.passive` (their bots stay home) until the "Enemy heroes"
  step releases them. One-off tips (low health, death, tower aggro, unspent
  gold, ultimate ready) keep coming afterwards.
* Spectating: online by room code ("Watch") or from the match list, or offline
  (Watch Bots: six bots, with pause and 1–8× speed). Spectators follow a hero
  (1–6 or click the top bar), use the auto camera (D: the nearest hero fight),
  or roam freely (F); V switches vision between both teams and either one. The
  followed hero's panel is shown read-only, and Tab shows the scoreboard.

## Wildbound

* Co-op only: room kind `coop`, 1–4 people against the Finest Four, who field
  one CPU tamer per player (Vesper, Morwen, Corvin, Ignatius, in that order).
  They play by the same rules and AI as everyone else and start as weak as the
  players: a first-stage critter at level 2 (`RIVALS` in `defs.js`; only Hard
  gives them a second-stage one). Their edge grows over the match: their gold
  and xp rates (`cpuGold`, `cpuXp`, % of a player's) rise linearly from a start
  value to an end value over `CPU_RAMP` (25) minutes — Relaxed 60→85, Normal
  85→120, Hard 100→145 (`cpuRate` in the sim). The lobby picks a starter
  (`starter`) and an outfit (`look`, 0–15 = template × 4 + palette); the host
  picks the difficulty (the CPU curve and how often CPU tamers think).
  `StartLockstep` params are `{seed, starterPicks, looks, difficulty}`; a
  `size` param (tamers per side) fills team 0 with bots for bot-only matches.
  Results use the same report agreement as the other lockstep games; there are
  no ratings.
* Map (`map.js`): two lanes between the bases, each with two academies and a
  Beacon (the core) behind them, a Lodge per base, neutral waystations (smaller
  Lodges), four gyms, a shrine, and groves of long grass where wild critters
  spawn. Rarity rises with distance from the lanes.
* Lane trainers (`K_TRAINER`): each side has a fixed roster, six per lane, half
  living in each of the lane's academies. At every wave call (30 s) the rested
  ones step out and throw out a Plain critter (Pipkit or Burrowl) at the lane
  level (`LANE_LEVEL`: 2 + ¾ per minute) with boosted stats (`LANE_STATS`:
  135% health, 125% attack, 120% defence), then follow a little behind it. They cannot be attacked. When their
  critter is knocked out they walk home: to their own academy if it stands,
  else the nearest academy of their side still standing, else the Beacon, and
  rest there (6 s) before the next call. Losing front academies therefore
  lengthens the walk and thins the lane, without ever creating or removing
  trainers. Only critters ever deal damage: academies, Beacons and base
  Lodges do not attack (`TOWERS_ATTACK` in `defs.js`), so they are pure
  health pools (academies 3600/5000, Beacon 10000). Fights are slow: all
  critter damage is scaled by `DMG_PCT` (31%), so a 1v1 between two weak
  critters lasts about 20 s; basic attacks come at most every 1.2 s, move
  ranges are 70% of their listed values (`MOVE_RANGE_PCT`), basic attack
  range is 1 tile melee and 3.2 tiles ranged, and wild critters chase only
  5 tiles from home (7 for legends).
  Lane critters gain a level for each enemy academy their side has taken, and
  from minute 40 (overtime) Beacons
  take 50% more damage, so a match where both sides have lost every academy
  still ends.
* Sim (`sim.js`): integer-only, 1/128 tiles, 20 ticks/s, like Thornwood. Each
  Tamer owns up to three party critters plus storage at a Lodge. A party
  critter is either in its Orb (carried) or out; out, it follows its Tamer and
  fights on its own (`auto`), or obeys an attack target and a queue of moves.
  Critters gain xp from fights (`xpToNext(L) = 80 + 70·L`) and learn up to four
  moves from their species list. Damage uses the move's element against the
  target's: ×2, ×½ or ×1 (`defs.js` has the chart). A wild critter below 40%
  health (`CATCH_HP`) can be caught, or at any health up to level 2
  (`CATCH_ANY_LEVEL`); the chance depends on its health, rarity, the Orb
  (Lure, Silver, Gold, Star) and status, plus a low-level bonus
  (`CATCH_LOW_LEVEL`: +60% at level 1, +40% at 2, +20% at 3, +10% at 4), so a
  full-health level-1 critter is a 60% catch with a Lure Orb. A critter that
  faints stays down in its orb until its tamer reaches the base (the base Lodge
  or its healing machine wakes it) or uses a Revive; waystations only heal the
  conscious. Bots head home when half their party is down. Orbs are expensive
  (Lure 800, Silver 1400, Gold 2400, Star 4200 gold): tamers start with none,
  and a Lure Orb costs what an average player has about four minutes in
  (300 starting gold plus ~500 earned). There is no other limit. A throw uses
  the orb up whether the catch holds, the critter breaks free or the orb
  misses. Common (rarity 0) wild critters in the outer groves start at level 1
  with reduced stats (`WILD_STATS`: 58% health, 52% attack, 80% defence), so a
  starter beats about three of them before it needs healing. A critter
  resting in its orb heals from empty to full in `ORB_REGEN` (60) seconds. Gyms hold a leader and their
  team; beating them grants a badge (passive bonuses for the whole team).
* Art (`art.js`, painted in code at load): 30 critters, each also painted from
  behind (the same painter with faces, bellies and muzzles left out: `eye` and
  `px` do nothing, parts marked `face` are skipped, and belly colours are
  swapped for the body colour). People share one painter (`person`) driven by
  a description (hat, hair, top, legs, cape, collar...): frames 0–3 are
  standing, two walking steps and a throw (an orb raised overhead), 4–7 the
  same from behind. Looks: 4 player templates × 4 palettes, the Finest Four
  (dark, caped, drawn 20% larger), 4 gym leaders, cadets (cap and shorts) and
  Finest heirs (blazer and bow tie).
* Rendering (`render.js`): the Thornwood terrain and parts code, an
  orthographic camera from the players' base, and all characters as billboards
  through `SpriteBatch3D` (`client/src/gfx/sprites3d.js`), drawn with
  `Renderer3D.drawSprites` (alpha-tested, so they also cast shadows). Facing
  comes from movement on screen (or the target): left/right mirrors the
  sprite, up the screen shows its back. The throw frame plays when a tamer or
  trainer sends a critter out, recalls one or throws an Orb. Squash, hop and
  lunge give the sprites motion. Academies are schoolhouses with a gable roof
  and a belfry in the team colour. Long grass is instanced tufts that sway and
  part around units. The ground is textured from a strip of 16×16 pixel tiles
  (`groundTexture` in `terrain.js`: specked grass, tufts, long-grass blades,
  pebbly dirt, flagstones, mossy forest floor, sand, blossoms), one tile per
  cell, multiplied over the vertex colours. Shadows are soft and light
  (`enableShadows` with `strength` 0.7 and a wider `blur`).
* Music (`music.js`, played by the library's `ChipMusic`): three short
  original loops — roaming (C major), long grass (A minor, sparse) and battle
  (E minor, quicker) — chosen each frame from the player's tamer: a fight
  involving it or its party in the last two seconds holds the battle tune for
  six more, standing in long grass picks the grass tune. Songs cross-fade;
  M toggles music, and the main and pause menus have Music and Sound volume
  sliders (the library's `music` and `sfx` volume groups), saved locally.
* Healing centre: the base Lodge is a brick-and-mint building with a flat,
  diamond-tiled roof and a healing machine outside. A tamer who walks within
  `HEAL_RANGE` of it has every critter in its orbs healed to full, fainted
  ones too (`healingMachine` in the sim; bots use it the same way). The
  `healed` event plays the machine's animation (one orb drops into the tray
  per critter, then they flash) and, for your own tamer, a bell chime.
* Academies (no longer attacking) heal friendly critters within
  `ACADEMY.healRange` (5 tiles) by `ACADEMY.heal` (3%) of their health each
  second, and each has a resident leader whose guard critter (`GUARD` in
  `defs.js`, role `R_GUARD`: a second-stage species per academy, lane level
  + 4) stands on the lane side of the academy, engages enemies within 5
  tiles, chases up to 6 and returns 60 s after being knocked out, until the
  academy falls. It stops a lone wave or tamer from overrunning an academy.
* Towns and gyms: four buildings stand around each base (`TOWN` in
  `map.js`, 3×3 tiles each, blocked in the map like other buildings, so the
  sim and every client agree). Each viewer sees their own base as a village
  of cottages with striped gable roofs and the enemy base as a city of
  three-storey brick blocks with crosshatch roofs; spectators see team 0's
  base as the village. The Grove Gym is a six-storey pagoda (gold stepped
  eaves, cream storeys with dotted panels, a spire of diamonds); the other
  gyms keep the hall.
* Command range: a tamer gives moves and attack/move orders only to party
  critters within `COMMAND_RANGE` (10 tiles); the sim ignores the rest (heel
  still works from anywhere), and the HUD greys them out as "too far".
* Interface: the library's `pixelTheme` and pixel font throughout (menus,
  lobby, HUD). In a match the HUD is small: a top bar (time, KOs, academies,
  badges), the minimap, and three party cards at the bottom centre, each with
  an orb icon that is shut while the critter is inside and open while it is
  out. Clicking a card opens its command menu (four moves with cooldowns,
  Recall, Auto, Heel) when the critter is near; a shut orb lets you click the
  ground to send it out; an empty card starts orb-throw mode, which only
  accepts wild critters. The bag sits beside the cards; the shop appears
  only beside a Lodge (with storage at the healing centre); a small card by
  the cursor describes whatever it is over.
* Controls: right-click walks or orders the selected critters to attack;
  click a card or press 1–3 for its menu, Q/W/E/R queue moves, F sends out at
  the cursor or recalls, 4–9 use bag items, B hides the shop, Tab scoreboard,
  M music. Spectating bot matches works like Thornwood's.

## Phase 2+ (not in the first slice)
WebRTC DataChannel transport · touch controls · SDF fonts · reconnect into a running
rollback or state-sync match (lockstep matches support it) · persistent (non-match)
rooms · per-game cookie isolation if untrusted games are ever hosted.
