# rts: the game server module of Untitled RTS

The module in `games/rts/` and `cmd/rts/` is under the MIT licence (the `LICENSE` file beside this page).

## New in this version

- **A missing player's place is held.** When a connection drops, the match freezes instead of ending, and the
  player can come back into it. The one who waits may end the match and win after 60 s, or once the other one's
  absences in that match add up to 2 minutes.
- **Chat and pings** are passed from one player to the other.

Both work only between copies of the game that have them too. Older copies are served as before, so this update can
be installed before or after the players get the new game. It adds no dependency, and the port, the manifest,
`cmd/rts` and the browser page are unchanged. To install it, see "Updating" below.

## What it is

A small slopframework game for one against one. It runs **no game rules**: the game runs on each player's computer,
and this server only holds the room (map, team colours, ready, countdown), then passes both players' commands on in
lockstep, passes their chat and pings on, and says how the match ended. The players use a desktop program, not a web
page; the `client/index.html` here only says so to somebody who clicks the game on your games page.

It uses what the framework already has:

- `game.New` and `DefineRoom` with one room kind, `match` (two seats, spectators are removed); `ListenAndServe`
- your identity service for logins, as every game does
- the room callbacks, `After` for its timers, and the lockstep relay with its rejoin (`StartLockstep`,
  `StopLockstep`, `RejoinWindow`, `SyncTimeout`)
- `store.Open`, only because the framework is handed a database

It adds no dependency and changes no file of yours. It listens on `127.0.0.1:8209` behind your web server, reads no
files of its own and starts no programs. It refuses a WebSocket that comes from another website (the desktop program
sends no `Origin` header, so there is no origin setting to make). One player's lobby messages are limited to 40 a
second. A command over 8192 bytes ends the match, and so does a player whose commands add up to more than 8 MiB in
one match, so that the turns kept in memory for a match are at most about 16 MiB (see "Settings").

**Chat and pings** are taken only from the two players of a running match, a frozen one included. A line is at most
200 characters; of one player's lines, and of their pings, at most 5 are read in any 5 seconds, unusable ones
included, and the rest are dropped. Chat text is passed on and the last 20 lines of a running match are
kept in memory, for a player who comes back. **It is never written to the log or to the disk.**

**It stores nothing.** The framework creates `data/rts.db` for it; the module writes nothing into it. Guest accounts
are your identity service's, as for every game.

## Install

For a repository that does not have the module yet. If `games/rts/` is there already, go to "Updating" below.

1. Add the two folders `games/rts/` and `cmd/rts/` to the repository (the zip has exactly these: unpack it in the
   repository's root). Nothing that is there already is overwritten.
2. Make sure port **8209** is free on the machine (`ss -ltn | grep 8209` prints nothing). For another port, change it
   in `games/rts/manifest.json` and in the default in `cmd/rts/main.go`.
3. Build and deploy as usual: `deploy/deploy.sh user@your-vm`.

   **Merging may already do this.** The repository's `deploy` workflow runs on every push to `main`, so if it is set
   up, merging a pull request with these folders installs the module without a further step. From framework commit
   `25c8d02` on, a deploy restarts only the servers whose program changed, so the other games and their matches keep
   running. **On an older version a deploy restarts all games**, so pick a quiet moment.
4. The new game needs nginx reloaded. `deploy.sh` does it if it may; otherwise
   `sudo nginx -t && sudo systemctl reload nginx`.
5. Check it: `/games/rts/status` answers `{"name":"rts","players":0,"rooms":0}`, and `./start.sh status` in the
   install folder lists `rts` as running.

`go run ./cmd/dev` does not include this game: its list is in `cmd/dev/main.go`, which is not changed.

### Updating from the version of December 2026

1. In the repository's root, delete `games/rts/` and `cmd/rts/` and unpack the zip there, so that the two folders
   are replaced as a whole. One file is new: `games/rts/server/chat.go`.
2. Deploy as usual (step 3 above, with what it says about merging and restarts). **Matches of this game that run at
   that moment end**, so pick a quiet moment.
3. Check `/games/rts/status` as in step 5 above. Port, nginx and database need nothing.

**Going back** to the version before: revert the commit that brought the update in and deploy again. Do not only copy
the old files over the new ones, because `chat.go` would stay behind. The players need to do nothing: their game then
behaves as with the old version. A lost connection ends the match (`dropped`), closing the game surrenders, and what
is written as chat or pinged goes nowhere; the players' pause still works.

## When a match goes wrong

The log is `logs/rts.log` in the install folder (`/srv/slop/logs/rts.log` by default). The module writes three kinds
of line:

```
INFO match started game=rts room=<id>
INFO match ended game=rts room=<id> turn=<number> reason=<reason>
WARN match not started game=rts room=<id> reason="the room changed during the countdown"
```

A line names the room, the turn and the reason, and nothing about a person: no name, no address, no message. The
other lines in the file are the framework's own (start, identity key, a slow or crashed room).

| reason | what happened |
|---|---|
| `finished` | the match was played to its end, by a win, a draw or a surrender |
| `forfeit` | a match that was holding places ended against one player: they stayed away and the other one ended it (and wins), or they gave up while no turns could carry a surrender |
| `dropped` | a player's program sent an oversized command, or more than 8 MiB of commands in one match; between older copies of the game, also a connection that closed or went silent |
| `desync` | the two computers' games no longer agreed |
| `disputed` | the two computers reported different results, or only one reported one; also when the waiting player ends a match although the missing player's computer had reported that the waiting player did not win it |
| `refused` | a player's game found at the start that it could not play this match |
| `abandoned` | nobody was left in the room |

For a problem, the lines around the time it happened are what helps.

**While a player is missing** (both copies of the game being new) no turns flow and the match waits. It does not end
by itself while the other player is there. After 60 s that player may end it and wins (unless the missing player's
computer had already reported a result that says otherwise: then nobody wins); a player can give up at any time. A
match that nobody is in ends after 10 minutes. A player who comes back is sent every turn so far, plays them again,
and play goes on 3 s after that. A pause that a player asks for is the game's own business: turns keep flowing and
the server does not notice it.

**Absences add up.** Each new drop starts the 60 s again, but the server also adds up how long each player has been
missing in one match, and at 2 minutes (`AwayLimit`) the other one may end the match at once. Nothing ends by itself
then either. Only the time the match stands counts, without the 3 s before turns flow again, and only when it is
clear whose it is:

- one player is gone and the other one is there: it is the gone player's time;
- both are there and only one of them had been gone: it is that player's, whose game is catching up, so coming back
  and never getting ready does not get round the limit (nobody can end a match while the other one is connected);
- both are gone, or both are back and both had been gone: it counts for neither.

The server sends the waiting player how long is left (the room event `claimWait`), and the game counts that down.

## Settings

The timings are in `Defaults()` in `games/rts/server/server.go`. `cmd/rts` takes only the usual `-addr`, `-db` and
`-identity`, which your `start.sh` passes.

| setting | value | what it is |
|---|---|---|
| `TickRate` | 20 a second | the room's clock; 2 ticks make one turn, so 10 turns a second |
| `StartDelay` | 1 s | wait before the first turn |
| `Countdown` | 3 s | countdown after both players are ready |
| `Silence` | 10 s | after this long without a message a player counts as lost, and a held connection is closed |
| `ReportWait` | 15 s | wait for the second player's result |
| `CloseAfter` | 5 s | how long an ended room stays open |
| `SyncTimeout` | 2 min | longest that play waits for a returned player who is catching up; after it play goes on |
| `ClaimAfter` | 60 s | how long a player must be missing before the other one may end the match |
| `AwayLimit` | 2 min | the same for all absences of one player in one match together |
| `ReapAfter` | 10 min | how long a match that nobody is in is kept |

Beside these, in the same file: a place is held for at most 24 hours (the framework then surrenders for the missing
player), and between older copies of the game the 60 s rejoin window the framework is given is never waited out,
because the match ends at once. A match that is waiting stays in memory with its turns until it ends.

**How much one match can hold.** `match.go` adds up each player's commands, 8 bytes for each beside its own, and ends
the match as `dropped`, naming that player, above 8 MiB (`maxMatchBytes`). An order to 150 units is about 320 bytes:
three such orders a second are 3.3 MiB an hour, and it takes over two hours of them to reach the limit. With both
players at it, the turns are 16 MiB in memory and 21.4 MiB as base64 in the message a returning player is sent; the
game takes up to 24 MiB. The framework closes a connection when one message takes more than 5 s to write, so a
return needs a line that carries the turns so far in that time: about 2 MiB after a long ordinary match, and up to
21.4 MiB if both programs were made to fill the limit.

## Remove

Delete `games/rts/` and `cmd/rts/` and deploy again: the server is stopped and its web and nginx files are gone.
`data/rts.db*` and `logs/rts.log` stay behind, because a deploy never touches `data/` and `logs/`; delete them by
hand.

## Tested against

This version: slopframework `25c8d02` (your `main` on 2026-12-23). Checked with `go vet`, built for Linux, its
manifest read by your `genconf`, and played through against a local copy on one Windows PC. It was not run on
`a21e074`, which the first version was also tested with. Nothing was tested on your server or behind your web
server.

Comments in the code that mention `tools/` or `packages/`, or numbers such as D-09, point into the game's own
repository. You need none of it to build or run the module.
