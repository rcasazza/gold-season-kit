# gold-season-kit

Free, open-source seasons and daily streaks for [Nakama](https://heroiclabs.com/nakama/) and Godot 4.

> Work in progress: milestone 2. Players can add gold to a weekly season leaderboard and read the standings. Season-end rewards, daily rewards, the Godot addon and the demo come in later milestones.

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

`DEV_MODE=true` switches the RPCs to a test season that resets every minute. It is for local testing only: Nakama keeps every period's records, and that season creates 1,440 periods a day. The test leaderboard is only created when dev mode is on, but once created it stays in the database; delete it from the Nakama console if a database that ran in dev mode goes to production.

## Tests

```bash
cd server
npm install
npm test             # build, bundle check, unit tests with coverage
npm run type-check
cd ..
node --test tools/e2e.js    # end-to-end tests against the running stack
```

The runner asks the server whether dev mode is on. The season tests need the stack started with `DEV_MODE=true` and are skipped otherwise; they wait for fresh one-minute periods, so a full run takes about a minute.

If you changed `NAKAMA_API_PORT`, run the e2e tests with `NAKAMA_URL=http://127.0.0.1:<port>`.

## Layout

| Path | Contents |
| --- | --- |
| `server/src/` | TypeScript module source |
| `server/scripts/check-bundle.js` | Fails the build unless the bundle is ES5 and registers RPCs the way Nakama requires |
| `server/test/` | Jest unit tests, plus tests that load the built bundle in a sandbox |
| `tools/e2e.js` | End-to-end tests over Nakama's REST API |
| `docs/design/` | Per-milestone design notes |
