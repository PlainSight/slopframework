# slopframework

A small foundation for browser games that need graphics and multiplayer without a framework's weight:

- **Client library** (`client/src`, plain ES modules + JSDoc, no build step): raw WebGL 2D batcher and instanced 3D renderer, runtime font atlas, immediate-mode WebGL UI (menus, text fields, keyboard/gamepad navigation), input bindings, WebAudio, and networking: **RPC**, **relay**, **state sync** (snapshot interpolation) and **rollback** (server-clocked, deterministic).
- **Go game-server library** (`server/game`): actor-model match rooms over WebSockets with the same three modes, plus per-game SQLite storage (`server/store`, pure Go).
- **Identity server** (`identity`, `cmd/identity`): a long-lived guest cookie gives every visitor an id and a name; players can optionally claim the account with a username and password. Game servers trust short-lived Ed25519 JWTs.
- **Blockfall** (`games/blockfall`): the reference game. A 1–8 player falling-block versus game with garbage, a solo mode, spectating, a leaderboard and Glicko-2 ratings. The simulation exists twice, in Go (authoritative) and JS (prediction), kept identical by cross-language test vectors.

Design decisions and the wire protocol are in [docs/DESIGN.md](docs/DESIGN.md).

## Run locally

Needs Go 1.23+.

```bash
go run ./cmd/dev
```

Open http://localhost:8080/games/. The dev server runs identity, every game server, the static files and the directory in one process; data goes in `data/dev/`. Open a second browser profile to play against yourself.

## Tests

```bash
go test ./...
```

```bash
cd client && npm install && npm test && npm run typecheck
```

`go test ./games/blockfall/sim -update` regenerates the vectors that the JS sim test replays.

## Deploy (one VM)

```bash
deploy/deploy.sh user@your-vm
```

`deploy.sh` runs `deploy/build.sh`. That builds static Linux binaries into `dist/`, assembles the static site, and generates `games.json` and the nginx locations from each `games/*/manifest.json`. It then streams the result to `/srv/slop` over a single SSH connection (one password prompt; only `tar` is needed on the VM) and runs `start.sh restart` on the VM. `data/` and `logs/` survive redeploys.

Everything is served under `/games/`, so it can sit alongside an existing site. To set up nginx the first time, add one line inside your existing `server { }` block, then run `sudo nginx -t && sudo systemctl reload nginx`:

```nginx
include /srv/slop/nginx/slop.conf;
```

HTTPS is optional for guests: the guest cookie works over plain HTTP and keeps a player's identity on that browser. Claiming an account (username and password, which is what lets a player sign in on another computer) needs HTTPS, for example via certbot, because the client hashes the password with WebCrypto, which browsers only allow in a secure context. Over HTTP the account panel says so instead of claiming.

URL layout:

| Path | Served by |
|---|---|
| `/games/` | game directory (`web/`) |
| `/games/lib/slop/` | client library |
| `/games/id/` | identity server (127.0.0.1:8100) |
| `/games/<name>/` | game client files |
| `/games/<name>/ws`, `/status` | game server (port from its manifest) |

Pages use relative paths (`../lib/slop/index.js`), and the library finds the identity server and game sockets relative to where it is served from (`siteURL()`), so only the build and nginx config know about the `/games/` prefix. Game names `lib` and `id` are reserved.

## Adding a game

1. Create `games/<name>/manifest.json` (name, title, description, players, a unique port) and `games/<name>/client/index.html`.
2. If it needs a server, create `cmd/<name>/main.go` using `server/game`: define a room kind, pick relay, state sync or rollback, and register RPCs.
3. On the client, use `createApp` for the canvas, loop, input and UI, `identity()` to get a token, and `GameClient` to connect to `/games/<name>/ws`.

`games/blockfall` shows all of these pieces working together.

## Layout

```
client/src/       JS library (core, gfx, ui, input, audio, net)
server/           Go library: game (rooms, sessions, modes), store, auth, wire
identity/         identity service
games/<name>/     manifest, client files, server logic
cmd/              binaries: identity, blockfall, dev (all-in-one), genconf
web/              directory page
deploy/           nginx config and build/deploy/start scripts
```

## License

MIT
