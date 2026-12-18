# gold-season-kit

Free, open-source weekly seasons, rank rewards and daily login streaks for Godot 4 games, on your own [Nakama](https://heroiclabs.com/nakama/) game server.

![Season Kit for Nakama: the season panel with the countdown, the player's rank, the top players, season rewards and the daily reward button](docs/thumbnail.png)

**Who it's for:** Godot 4 developers who want a weekly competition and a daily reward in their game without writing the backend. Your game calls it from GDScript; the server side is a ready-made Nakama module.

**What you run:** Nakama 3.43 with Postgres. The included Docker setup runs both on your machine for development, and on a small Linux server (VPS) for real players once you've followed the [going-live checklist](docs/integration.md#going-live). Any other Nakama 3.43 host that loads JavaScript runtime modules, such as Heroic Labs' managed Heroic Cloud, may work but is untested.

**What your players get:**

- **A weekly season.** Their scores go on a leaderboard that resets every Monday at 00:00 UTC. When a season ends, everyone who scored gets gold by final rank (by default 500 for 1st down to 25 for taking part), claimed once into their Nakama wallet.
- **A daily reward with a 7-day streak.** One claim per day, growing from 10 to 100 gold; missing a day starts over.
- **A ready-made season screen** (above): countdown, rank, top players, rewards to claim and the daily button. Use it as is or build your own on the GDScript client.

**Why it's safe to rely on** (details in [Known limits](#known-limits)):

- A reward pays once, even if a claim is retried.
- Players can't write the leaderboard or create their own rewards. Scores still come from the game; the server caps each one.
- Seasons that end while the server is down are settled when it comes back (up to five).

Apache-2.0. A Nakama server module in TypeScript, a Godot 4 addon and a small demo game ([see it play](#demo-gold-rush-lite)). Nakama is a trademark of Heroic Labs; this project is not affiliated with Heroic Labs.

Written largely with Claude Code (an AI coding assistant) under the maintainer's direction, then reviewed and tested; the [design notes](docs/design/) record each step's reviews and test results.

## Quick start (about 15 minutes)

You need Docker with Compose v2, git, and Godot 4.7 or 4.8 (the standard build, not .NET). Node 22 or later is needed only for the tests and the seed script. On Windows, run the commands in Git Bash.

1. Get the code:

   ```bash
   git clone https://github.com/rcasazza/gold-season-kit.git
   cd gold-season-kit
   ```

2. Create `.env` and turn on dev mode, which makes seasons last one minute so you see a reward quickly:

   ```bash
   cp .env.example .env
   ```

   Then set `DEV_MODE=true` in `.env`. If another Nakama already uses ports 7350 or 7351, change `NAKAMA_API_PORT` and `NAKAMA_CONSOLE_PORT` there too.

3. Start Postgres and Nakama. The first run downloads the images and builds the module, which takes a few minutes:

   ```bash
   docker compose up -d --wait
   ```

   It returns once Nakama is healthy. If it fails, `docker compose logs build nakama` shows why.

4. Fetch the demo's Godot dependencies (the Nakama Godot client and GUT, at pinned commits):

   ```bash
   sh tools/fetch_godot_deps.sh demo/gold_rush_lite
   ```

5. Run the demo. In the Godot project manager, choose **Import**, select `demo/gold_rush_lite/project.godot`, open it, and press **F5** (Run Project). If you changed the API port, first enter `-- --port=<port>` under Debug > Customize Run Instances > Main Run Args.

   Or from the command line. Import once, then run. On macOS `godot` is `/Applications/Godot.app/Contents/MacOS/Godot`:

   ```bash
   godot --headless --path demo/gold_rush_lite --import
   godot --path demo/gold_rush_lite -- --port=7350
   ```

6. Play: collect gold for 60 seconds. After the round you see your rank, and the season panel opens. Within a minute the test season resets and a reward appears: claim it and your gold goes up. Back in the menu, claim the daily reward.

7. Optional: fill the board with 30 bot players (dev servers only):

   ```bash
   node tools/seed_players.js --url http://127.0.0.1:7350
   ```

8. Stop the server with `docker compose down`. Add `-v` to delete its data.

Two clones on one machine share Docker volumes, because `docker-compose.yml` names the project. Set `COMPOSE_PROJECT_NAME` in `.env` to keep them apart.

## Use it in your game

**Server.**
1. Copy `server/`, `docker-compose.yml` and `.env.example` into your project. To add the module to a Nakama server you already run, or to merge it with your own TypeScript module, see [Integration](docs/integration.md#1-add-the-server-module).
2. Set seasons, rewards and daily amounts in `server/config/seasons.json` ([every setting](docs/configuration.md)). They are compiled into the module, so rebuild and restart after a change.

Before real players connect:
- Change every key and password in `.env`, including the three signing keys. The defaults are public, and the signing keys let anyone who knows them log in as any player.
- Keep `DEV_MODE=false`.
- Pass a changed server key or port to your client, and to the seed script (`--server-key`, `--url`).

**Client.** Copy `addons/season_kit` into your Godot project. It's in this repo and in the `season_kit-v<version>.zip` on each [release](https://github.com/rcasazza/gold-season-kit/releases). See the [addon README](godot/addons/season_kit/README.md).

**Documentation:**
- [Godot guide](docs/godot-guide.md): a step-by-step guide for Godot games, with GDScript for logging in, player names, submitting scores, your own season UI, daily rewards, notifications and errors.
- [Integration guide](docs/integration.md): adding the kit to your server and game, other engines, cheating, going live, running it, troubleshooting.
- [Configuration](docs/configuration.md): every `seasons.json` and `.env` setting.
- [Server API reference](docs/api.md): every RPC's input, output and errors, the notification, and what the module stores.

## Why not something else?

Other options, as of December 2026:

- **Nakama's own leaderboards or tournaments, plus a hook.** Nakama resets them on a schedule and runs your code when a period ends, where you can pay rewards ([Nakama docs](https://heroiclabs.com/docs/nakama/concepts/tournaments/)). That's what this kit does, with the edge cases handled:
  - Rewards by rank tier, with tied scores sharing a rank.
  - Each reward paid once, even if a claim is retried.
  - Seasons that ended while the server was down are settled when it comes back.
  - Players can't create their own rewards.

  It also adds daily streaks, a GDScript client and a season screen. If you'd rather write this yourself, [Season end and rewards](#season-end-and-rewards) and [Known limits](#known-limits) list the cases to cover.
- **[Hiro](https://heroiclabs.com/hiro/), from Heroic Labs.** A commercial library of game systems on Nakama: economy, achievements, event leaderboards and more. It's licensed per developer, priced on request, and its Godot client is in preview, available on request. If you need more than seasons and daily rewards, look at Hiro. This kit is free and does only those two.
- **[Talo](https://trytalo.com/).** Open source and self-hostable, with a Godot plugin, leaderboards that reset daily to yearly, saves and stats. It covers more ground than this kit, but its docs don't show rewards paid by final rank when a leaderboard resets. Choose Talo if you don't need Nakama or rank rewards.
- **Hosted services, such as [LootLocker](https://lootlocker.com/).** There's no server to run, there's a Godot SDK, and LootLocker's leaderboards can reset and give rewards. The trade-off is that the service isn't yours: its pricing, limits and lifetime are the provider's. With this kit, the server, the data and the code are yours.

## Run the server

```bash
cp .env.example .env    # optional: change keys, ports or DEV_MODE
docker compose up -d --wait
```

This builds the TypeScript module inside a container, then starts Postgres 16.8 and Nakama 3.43.0 with the module loaded. The API listens on `127.0.0.1:7350` and the console on `http://127.0.0.1:7351` (ports configurable in `.env`).

After changing server code:

```bash
docker compose run --rm build && docker compose restart nakama
```

See `.env.example` for the characters allowed in the Postgres password and how to change it after the first run.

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
2. At startup and after each reset hook: the latest ended season and the four before it, so seasons that ended while the server was down, or whose settlement failed, are caught up (Nakama does not run reset hooks for resets it missed). Claiming a reward from a part-settled season also finishes it.
3. `season_settle`, a server-only RPC (call it with the http key) for anything else:

```bash
curl -X POST "http://127.0.0.1:7350/v2/rpc/season_settle?http_key=defaulthttpkey&unwrap" -d '{}'
curl -X POST "http://127.0.0.1:7350/v2/rpc/season_settle?http_key=defaulthttpkey&unwrap" \
  -d '{"leaderboard_id":"gold_season_v1","expiry":1766361600}'
```

## Daily rewards

Players claim one reward per UTC day with `daily_claim`. Consecutive days build a streak: days 1 to 7 pay 10, 15, 20, 25, 30, 40 and 100 gold, then day 8 starts again at day 1. Missing a UTC day resets the streak to day 1. Change the amounts and the currency in the `daily` section of `server/config/seasons.json`; the number of amounts is the streak length.

- `daily_status` returns `can_claim`, `claimed_today`, `streak`, `next_reward`, `next_claim_at`, `streak_expires_at` and the full `rewards` list, for a "claim within 5h to keep your streak" style UI.
- A claim writes the player's streak state (version-checked) and pays the wallet in one database transaction, so parallel claims pay once.
- If the server clock moves back, a player who already claimed "later" can't claim again until the day after that claim.

## Dev mode

`DEV_MODE=true` switches the RPCs to a test season that resets every minute. It is for local testing only: Nakama keeps every period's records, and that season creates 1,440 periods a day. The test leaderboard is only created when dev mode is on, but once created it stays in the database; delete it from the Nakama console if a database that ran in dev mode goes to production.

Dev mode also enables `dev_set_day_offset {"days": N}` (N from -31 to 400), which shifts the calling player's daily-reward date so streaks can be tested without waiting. Add `"reset_state": true` to clear the player's streak. Any player can call it while dev mode is on, so never run dev mode where real players can reach it.

## Known limits

- **Single node.** The kit targets a single Nakama node.
- **UTC only.** The weekly season resets at 00:00 UTC on Monday, and the daily reward day starts at UTC midnight, for every player.
- **Leaderboard ids can't change settings.** Nakama never changes an existing leaderboard, so a new cron needs a new leaderboard id.
- **Missed resets.** The startup check and each reset settle the latest five ended seasons. If the server was down for longer than that, settle older ones with `season_settle` and their end time. A reset that happens while Nakama is starting up is missed by both the hook and the startup check, and is settled at the next reset; run `season_settle {}` after a restart near a reset to settle it sooner.
- **Last-instant scores.** A score submitted in the last instant before a reset can be committed after the season is settled and miss its reward.
- **Client-reported scores.** The server caps a submit at 50 gold and one per second, but a modified client can still submit the cap every time.
- **Live rank vs reward rank.** Live ranks (`season_submit`, `season_info`) are Nakama's leaderboard positions, which break ties by who scored first. Rewards rank equal scores together, so a tied player's reward can show a better rank than the live one (for example, live rank 16, reward rank 13).
- **Notifications.** Notifications lost to a crash during settlement are not resent. The rewards themselves are not affected.
- **Dev-mode data.** Daily state created with `DEV_MODE=true` (shifted dates) stays in the database. Use a separate database for testing, or `dev_set_day_offset {"days":0,"reset_state":true}` per player.
- **Windows** is untested; the shell scripts need Git Bash.

## Demo: Gold Rush Lite

`demo/gold_rush_lite` is a small Godot 4 game that uses the addon: log in with the device, collect gold for 60 s, submit the gold, then open the season panel and claim rewards. The [quick start](#quick-start-about-15-minutes) runs it.

![Gold Rush Lite demo: play a round, see your rank, claim the season reward and the daily reward](docs/demo.gif)

Settings:
- Server: `NAKAMA_HOST`, `NAKAMA_PORT`, `NAKAMA_SERVER_KEY` and `NAKAMA_SCHEME` env vars, or user args such as `-- --port=7350 --server-key=...`.
- `--profile=NAME` gives a second instance its own account.
- `--round-seconds=N` (5–60) shortens the round.

Tools:
- `node tools/seed_players.js --url http://127.0.0.1:7350` fills the board with 30 bot players. Use it on a dev server only.
- `GODOT=/path/to/godot NAKAMA_PORT=7350 sh tools/smoke_demo.sh` runs a headless check of the whole flow.
- `node tools/record_demo.js` re-records the GIF. It refuses servers that aren't in dev mode.

The demo keeps its own copy of the addon. Edit only `godot/addons/season_kit`, then run `sh tools/sync_addon.sh` (`--check` fails if the copies differ).

## Godot addon development

`godot/addons/season_kit` holds `SeasonKitClient` (await-able calls for every player RPC) and a drop-in `SeasonKitPanel` scene. See [its README](godot/addons/season_kit/README.md).

`godot/` is a small Godot project for developing the addon. Fetch its dependencies once:

```bash
sh tools/fetch_godot_deps.sh
```

Run the addon's unit tests (no server needed), and the demo's:

```bash
GODOT=/Applications/Godot.app/Contents/MacOS/Godot sh tools/test_godot.sh
GODOT=/Applications/Godot.app/Contents/MacOS/Godot sh tools/test_demo.sh
```

Check every client method against a running stack in dev mode. It takes 1 to 2 minutes, because it waits for a season reset:

```bash
NAKAMA_PORT=7350 /Applications/Godot.app/Contents/MacOS/Godot --headless --path godot
```

Build the addon zip for a release with `sh tools/package_addon.sh` (writes `dist/season_kit-v<version>.zip`).

## Tests

```bash
cd server
npm ci
npm test             # build, bundle check, unit tests with coverage
npm run type-check
cd ..
node --test tools/test/*.test.js       # tests for the Node and shell tools
node tools/check_release.js  # versions, pins, links and docs agree
node --test tools/e2e.js     # end-to-end tests against the running stack
GODOT=/path/to/godot NAKAMA_PORT=7350 sh tools/test_guide.sh   # runs every example in docs/godot-guide.md (dev mode, 1-2 min)
```

The e2e runner asks the server whether dev mode is on. The season tests need the stack started with `DEV_MODE=true` and are skipped otherwise; they wait for fresh one-minute periods, so a full run takes a few minutes. The missed-reset test (T10) stops and starts the Nakama container; it runs only with `E2E_DOCKER=1`. If you changed `NAKAMA_API_PORT`, run the e2e tests with `NAKAMA_URL=http://127.0.0.1:<port>`.

CI runs the server, tool and e2e tests on Linux. The Godot tests need a Godot binary and run locally.

## Pinned versions

| Component | Version |
| --- | --- |
| Nakama | `heroiclabs/nakama:3.43.0` |
| Postgres | `postgres:16.8-alpine` |
| Node (module build) | `node:26.15.0-alpine` |
| Nakama runtime typings | `nakama-common` v1.50.0 |
| Nakama Godot client | v3.4.0 (commit `14b7f70`), from GitHub, not the older Asset Library version |
| GUT (tests only) | v9.7.1 |
| Godot | tested on 4.7.2 and 4.8 |

## Layout

| Path | Contents |
| --- | --- |
| `server/src/` | TypeScript module source |
| `server/config/seasons.json` | Season, reward and daily settings |
| `server/test/` | Jest unit tests, plus tests that load the built bundle in a sandbox |
| `godot/addons/season_kit/` | The Godot addon |
| `demo/gold_rush_lite/` | The demo game |
| `tools/` | Dependency fetch, e2e tests, seed, smoke, recording, packaging and release-check scripts |
| `docs/design/` | Design notes for each step of the build |

## License

Apache License 2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE). The Nakama Godot client (Apache-2.0) and GUT (MIT) are downloaded by `tools/fetch_godot_deps.sh`, keep their own licenses, and are not part of this repository.
