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
| Audio | Small WebAudio wrapper: buffers, procedural tones, volume groups. |
| Go | 1.23+. Dependencies: `coder/websocket`, `modernc.org/sqlite`, `golang.org/x/crypto`. |
| Licence | MIT. JS library and Go module are versioned together. |

## Repository layout

```
client/            JS library (served at /games/lib/slop/)
  src/core         app scaffold, fixed-step loop, events
  src/gfx          WebGL helpers, 2D batch, 3D renderer, fonts, math
  src/ui           immediate-mode UI, theme, hidden text input, account widget
  src/input        keyboard / pointer / gamepad + action bindings
  src/audio        WebAudio wrapper
  src/net          identity, connection, codec, state sync, rollback
  test/            node --test unit tests
server/            Go game-server library
  auth/            Ed25519 JWT sign/verify
  store/           SQLite open/migrate/KV helpers
  wire/            binary codec + protocol constants
  game/            server, sessions, rooms, RPC, rollback relay, state sync, relay
identity/          identity service (package) — cmd/identity is the binary
games/blockfall/
  manifest.json
  client/          static game files
  sim/             Go simulation (authoritative)
  server/          Go game server (package + main in cmd)
cmd/
  identity/        identity server binary
  blockfall/       Blockfall server binary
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
| `0x30` USER | both | `op, u16 type, payload…` |

Built-in RPCs: `room.create {kind, private}`, `room.join {code}`, `room.quick {kind}`,
`room.spectate {id}`, `room.leave`, `room.list {kind}`.
Built-in events: `room.update`, `room.left`, `rb.start`, `rb.end`.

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

The simulation contract for JS is `{init(params), step(state, inputs, frame), clone(state), hash(state)}`.
Inputs are `u32` bitmasks. Games with analog input pack them into the 32 bits.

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

## Phase 2+ (not in the first slice)
WebRTC DataChannel transport · touch controls · SDF fonts · reconnect into a running
match · persistent (non-match) rooms · per-game cookie isolation if untrusted games
are ever hosted.
