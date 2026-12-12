# slopframework

A small foundation for browser games that need graphics and multiplayer without a framework's weight:

- **Client library** (`client/src`, plain ES modules + JSDoc, no build step): raw WebGL 2D batcher and instanced 3D renderer (with a `MeshBuilder` for low-poly geometry, perspective or orthographic cameras, ray picking and screen projection, and shadow mapping for the sun, and camera-facing pixel-art sprite billboards that cast shadows), runtime font atlas, a pixel-art toolkit (`PixelView` low-res canvas, built-in bitmap font, chunky `pixelTheme`), immediate-mode WebGL UI (menus, text fields, keyboard/gamepad navigation), input bindings (with `input.capture` to keep browser shortcuts such as Ctrl+1–9 away from the game, and fullscreen with a keyboard lock and an optional pointer lock that draws the cursor in-game, so the browser's exit-fullscreen button never pops up), WebAudio (with `ChipMusic`, a small chiptune sequencer for songs written as text patterns, cross-fading between them), and networking: **RPC**, **relay**, **state sync** (snapshot interpolation, plus client-side prediction with `InputPredictor`), **rollback** (server-clocked, deterministic, with input delay and spectators) and **lockstep** (`LockstepSession`: the server only relays timestamped commands; observers who join mid-match fast-forward through the command log; a dropped player's slot is held while the match pauses, and they rejoin by fast-forwarding).
- **Go game-server library** (`server/game`): actor-model match rooms over WebSockets with the same modes, a reusable `Lobby` (host, ready-up, countdowns, results), per-player input queues for predicted games, a lockstep command relay with desync detection, Glicko-2 ratings and leaderboards (`server/rating`), and per-game SQLite storage (`server/store`, pure Go).
- **Identity server** (`identity`, `cmd/identity`): a long-lived guest cookie gives every visitor an id and a name; players can optionally claim the account with a username and password. Game servers trust short-lived Ed25519 JWTs.
- **Six games** that exercise the library. The first three keep their simulation in both Go (authoritative) and JS (client), kept identical by cross-language test vectors; the lockstep games (Ironvale, Thornwood, Wildbound) have a JS-only sim, because their servers never run it:
  - **Blockfall** (`games/blockfall`): 1–8 player falling-block versus with garbage, solo mode, spectating and ratings. Rollback.
  - **Brawlbit** (`games/brawlbit`): a 1v1 pixel-art fighting game at 60 fps with rollback netcode, three original fighters, specials, combos, a CPU opponent, local versus, training mode and chunky pixel menus.
  - **Kartwheel** (`games/kartwheel`): low-poly 3D kart racing for up to six, with bots, drifting, items and boost pads. Server-authoritative state sync with client-side prediction.
  - **Ironvale** (`games/ironvale`): a real-time strategy game for 1v1, 2v2 or free-for-all (3–4 players on a four-corner map). Two races (Forge and Bloom), five units each, ore and flux, building and gathering, fog of war shared with allies, CPU opponents and allies, and mid-match observers. Isometric view with pixel-art creature sprites painted in code. Deterministic lockstep; the server only relays commands.
  - **Thornwood** (`games/thornwood`): a 3v3 lane battler in a low-poly 3D forest with rolling hills, a sunken river and real-time shadows, seen from an isometric camera. Six heroes with four abilities each (every hero has one skill shot with its own effect: pull, pierce, blast, sleep, knock-back or jump), melee and ranged creep waves, three lanes with five towers each, a 16-item shop (10 basic items, 6 combined recipes, 4 slots per hero), and neutral camps of spiders, gnomes, mushroom folk and a moss dragon. Bots fill any empty place, online or offline. A guided tutorial teaches the basics with tooltips, and spectators can watch online matches or bot games with follow, auto and free cameras. Lockstep, like Ironvale.
  - **Wildbound** (`games/wildbound`): a co-op creature-catching lane battler for 1–4 players on a two-lane map; one of the Finest Four, a dark CPU rival who starts as weak as you but grows stronger as the match goes on, rises for each player. Each Tamer carries up to three critters (30 species, 9 elements with type advantages, 4 moves each, levelling from fights) that they throw out and recall at will, order to attack, and queue moves for. Lane waves are young academy trainers with Plain critters: when their critter is knocked out they walk back to their academy (or the nearest one still standing) and rest before marching again. Wild critters roam the long grass of the groves, rarer ones deeper in; weaken one and throw an Orb to catch it — Orbs are expensive (the cheapest costs about four minutes of earnings) and lost if the catch fails. Academies heal friendly critters nearby, and each has a resident leader whose strong critter guards it. Lodges sell Orbs and potions; the healing centre at base heals every critter in its orb when you walk up to its machine; and four neutral gyms (one a tall pagoda) award badges with passive bonuses. Your base is a village of cottages; the enemy's is a city of tall blocks. Simple 3D world with every character a pixel-art billboard sprite (`SpriteBatch3D`) seen from the front or back, with a throw pose; players pick one of four outfits in four colours. Chiptune music changes between roaming, long grass and battle. A small pixel-style HUD: three party cards whose orbs show who is out, with a command menu for critters near you. A match takes about 30 minutes. Lockstep.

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

`go test ./games/<name>/sim -update` regenerates the vectors that the JS sim tests replay (Blockfall, Brawlbit and Kartwheel).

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
2. If it needs a server, create `cmd/<name>/main.go` using `server/game`, and register it in `cmd/dev/main.go`. Define a room kind, embed `game.Lobby` for the usual lobby → match → results flow, and pick a networking mode:
   - **rollback** for fast, deterministic games with few players (fighting, versus puzzles);
   - **state sync + input queue** for server-authoritative games where clients predict their own entity (racing, action);
   - **lockstep** for games with many units and a deterministic client sim (RTS): the server relays commands only;
   - **relay** or plain room messages for everything else.
3. On the client, use `createApp` for the canvas, loop, input and UI, `identity()` to get a token, and `GameClient` to connect to `/games/<name>/ws`.

The six games show these combinations: Blockfall and Brawlbit use rollback, Kartwheel uses prediction, Ironvale, Thornwood and Wildbound use lockstep. All six use `Lobby`; all but co-op Wildbound use `server/rating`.

## Layout

```
client/src/       JS library (core, gfx, ui, input, audio, net)
server/           Go library: game (rooms, sessions, modes), store, auth, wire
identity/         identity service
games/<name>/     manifest, client files, server logic
cmd/              binaries: identity, one per game, dev (all-in-one), genconf
web/              directory page
deploy/           nginx config and build/deploy/start scripts
```

## License

MIT
