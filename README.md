# gold-season-kit

Free, open-source seasons and daily streaks for [Nakama](https://heroiclabs.com/nakama/) and Godot 4.

> Work in progress: milestone 5. The server module (weekly seasons, rewards, claims, daily streaks) and the Godot 4 addon work. The demo comes next.

## Requirements

- Docker with Compose v2
- Node 22 or later (only for running tests and the e2e runner on the host)

## Run the server

```bash
cp .env.example .env    # optional: change keys, ports or DEV_MODE
docker compose up
```

This builds the TypeScript module inside a container, then starts Postgres 16.8 and Nakama 3.43.0 with the module loaded. The API listens on `127.0.0.1:7350` and the console on `http://127.0.0.1:7351` (ports configurable in `.env`).

After changing server code:

```bash
docker compose run --rm build && docker compose restart nakama
```

The default keys in `.env.example` are public. See `.env.example` for the characters allowed in the Postgres password and how to change it after the first run. Change every one of them before exposing the server beyond your machine.

## Seasons

Settings live in `server/config/seasons.json` and are compiled into the module, so changes need a rebuild and restart.

- The weekly season resets at 00:00 UTC every Monday (all cron times are UTC).
- `season_submit` accepts `{"gold": n}` with n an integer from 1 to 50, at most once per second per player. Only the server writes the leaderboard; clients cannot.
- `season_info` returns the season's start and end times, the caller's rank and score, and the top 20.
- Nakama never changes an existing leaderboard. If you change a season's cron, give it a new id (for example `gold_season_v2`). The module refuses to start if an existing leaderboard's settings don't match the config.

### Season end and rewards

When a season ends, the kit gives every player a reward entry by final rank (default: 1st 500 gold, 2nd–3rd 300, 4th–10th 150, 11th–50th 75, anyone else who scored 25) and sends a persistent "Season ended" notification. Equal scores share a rank, so ties always get the same reward. Players see unclaimed rewards in `season_info` and claim them with `season_claim {"reward_id"}`, which pays the gold into their Nakama wallet exactly once (the claim record and wallet update are one database transaction).

Seasons are settled three ways, and settling twice is harmless:

1. Nakama's leaderboard reset hook, at the moment the season ends.
2. At startup, for the most recent season that ended while the server was down (Nakama does not run reset hooks for resets it missed).
3. `season_settle`, a server-only RPC (call it with the http key) for anything else:

```bash
curl -X POST "http://127.0.0.1:7350/v2/rpc/season_settle?http_key=defaulthttpkey&unwrap" -d '{}'
curl -X POST "http://127.0.0.1:7350/v2/rpc/season_settle?http_key=defaulthttpkey&unwrap" \
  -d '{"leaderboard_id":"gold_season_v1","expiry":1766361600}'
```

Known limits:

- The kit targets a single Nakama node.
- A score submitted in the last instant before a reset can be committed after the season is settled and miss its reward.
- If the server was down for more than one reset, only the latest missed season is settled automatically; settle older ones with `season_settle` and their end time.
- A reset that happens while Nakama is starting up is missed by both the hook and the startup check; run `season_settle {}` after a restart near a reset.
- Live ranks (`season_submit`, `season_info`) are Nakama's leaderboard positions, which break ties by who scored first. Rewards rank equal scores together, so a tied player's reward can show a better rank than the live one (for example, live rank 16, reward rank 13).
- Notifications lost to a crash during settlement are not resent. The rewards themselves are not affected.
- Daily state created while testing with `DEV_MODE=true` (shifted dates) stays in the database. Use a separate database for testing, or `dev_set_day_offset {"days":0,"reset_state":true}` per player.

### Demo: Gold Rush Lite

![Gold Rush Lite demo](docs/demo.gif)

`demo/gold_rush_lite` is a small Godot 4 game that uses the addon: log in with the device, collect gold for 60 s, submit the gold, then open the season panel and claim rewards.

1. Run the server with `DEV_MODE=true` for the 1-minute test season.
2. Fetch the demo's dependencies: `tools/fetch_godot_deps.sh demo/gold_rush_lite`.
3. Open the project in Godot 4.7, or run `godot --path demo/gold_rush_lite`.

The demo's settings:
- Server: `NAKAMA_HOST`, `NAKAMA_PORT`, `NAKAMA_SERVER_KEY` and `NAKAMA_SCHEME` env vars, or user args such as `-- --port=7450`.
- `--profile=NAME` gives a second instance its own account.
- `--round-seconds=N` (5–60) shortens the round.

Tools:
- `node tools/seed_players.js --url http://127.0.0.1:7350` fills the board with 30 bot players. Use it on a dev server only.
- `tools/smoke_demo.sh` runs a headless check.
- `node tools/record_demo.js` re-records the GIF. It refuses servers that aren't in dev mode.

The demo keeps its own copy of the addon. Edit only `godot/addons/season_kit`, then run `tools/sync_addon.sh` (`--check` fails if the copies differ).

### Daily rewards

Players claim one reward per UTC day with `daily_claim`. Consecutive days build a streak: days 1 to 7 pay 10, 15, 20, 25, 30, 40 and 100 gold, then day 8 starts again at day 1. Missing a UTC day resets the streak to day 1. Change the amounts and the currency in the `daily` section of `server/config/seasons.json`; the number of amounts is the streak length.

- `daily_status` returns `can_claim`, `claimed_today`, `streak`, `next_reward`, `next_claim_at`, `streak_expires_at` and the full `rewards` list, for a "claim within 5h to keep your streak" style UI.
- A claim writes the player's streak state (version-checked) and pays the wallet in one database transaction, so parallel claims pay once.
- If the server clock moves back, a player who already claimed "later" can't claim again until the day after that claim.
- The day boundary is UTC midnight for everyone.

`DEV_MODE=true` switches the RPCs to a test season that resets every minute. It is for local testing only: Nakama keeps every period's records, and that season creates 1,440 periods a day. The test leaderboard is only created when dev mode is on, but once created it stays in the database; delete it from the Nakama console if a database that ran in dev mode goes to production.

Dev mode also enables `dev_set_day_offset {"days": N}` (N from -31 to 400), which shifts the calling player's daily-reward date so streaks can be tested without waiting. Add `"reset_state": true` to clear the player's streak. Any player can call it while dev mode is on, so never run dev mode where real players can reach it.

## Godot addon

`godot/addons/season_kit` holds `SeasonKitClient` (await-able calls for every player RPC) and a drop-in `SeasonKitPanel` scene. See [its README](godot/addons/season_kit/README.md). Tested on Godot 4.7.2 with the Nakama Godot client v3.4.0.

`godot/` is a small Godot project for developing the addon. Fetch its dependencies (the Nakama client and the GUT test framework, at pinned commits) once:

```bash
tools/fetch_godot_deps.sh
```

Run the addon's unit tests (no server needed):

```bash
GODOT=/Applications/Godot.app/Contents/MacOS/Godot tools/test_godot.sh
```

Check every client method against a running stack in dev mode. It takes 1 to 2 minutes, because it waits for a season reset:

```bash
NAKAMA_PORT=7350 /Applications/Godot.app/Contents/MacOS/Godot --headless --path godot
```

## Tests

```bash
cd server
npm install
npm test             # build, bundle check, unit tests with coverage
npm run type-check
cd ..
node --test tools/e2e.js    # end-to-end tests against the running stack
```

The runner asks the server whether dev mode is on. The season tests need the stack started with `DEV_MODE=true` and are skipped otherwise; they wait for fresh one-minute periods, so a full run takes a few minutes. The missed-reset test (T10) stops and starts the Nakama container; it runs only with `E2E_DOCKER=1`.

If you changed `NAKAMA_API_PORT`, run the e2e tests with `NAKAMA_URL=http://127.0.0.1:<port>`.

## Layout

| Path | Contents |
| --- | --- |
| `server/src/` | TypeScript module source |
| `server/scripts/check-bundle.js` | Fails the build unless the bundle is ES5 and registers RPCs the way Nakama requires |
| `server/test/` | Jest unit tests, plus tests that load the built bundle in a sandbox |
| `tools/e2e.js` | End-to-end tests over Nakama's REST API |
| `docs/design/` | Per-milestone design notes |
