# Integrating the kit into your game

How to add the kit to a real game and run it. The [quick start](../README.md#quick-start-about-15-minutes) gets the demo running; this page picks up from there.

- [1. Add the server module](#1-add-the-server-module)
- [2. Add the client](#2-add-the-client)
- [3. Wire it into your game loop](#3-wire-it-into-your-game-loop)
- [Trust and cheating](#trust-and-cheating)
- [Going live](#going-live)
- [Running it](#running-it)
- [Troubleshooting](#troubleshooting)

## 1. Add the server module

The module is one JavaScript file, `server/build/index.js`, built from `server/src`. Nakama loads **one** JavaScript entry file (the `runtime.js_entrypoint` setting), so how you add it depends on what your server already runs.

**A. You have no Nakama server yet.** Use this repo's Docker setup: copy `server/`, `docker-compose.yml` and `.env.example` into your project, edit [`server/config/seasons.json`](configuration.md), and run `docker compose up -d --wait`. Done.

**B. You run Nakama with Go or Lua modules only, or none.**
1. Build the module: `cd server && npm ci && npm run build`.
2. Copy `server/build/index.js` into your Nakama modules folder (`runtime.path`, by default `data/modules`).
3. Point `runtime.js_entrypoint` at it, relative to that folder, for example `js_entrypoint: index.js` in your config, or `--runtime.js_entrypoint index.js`.
4. Make sure none of your RPC ids clash with the kit's: `hello`, `season_info`, `season_submit`, `season_claim`, `season_settle`, `daily_status`, `daily_claim`, `dev_set_day_offset`.
5. Set your server key, http key and signing keys (`socket.server_key`, `runtime.http_key`, `session.encryption_key`, `session.refresh_encryption_key`, `console.signing_key`) if you haven't. Dev mode is off unless you add `DEV_MODE=true` to `runtime.env`; leave it off in production.
6. Set `session.refresh_token_expiry_sec` longer than `session.token_expiry_sec`. Nakama's default refresh lifetime is 1 hour, so if your sessions last longer than that they can never be refreshed, and players are logged out when they expire. This repo uses 2 hours and 7 days ([`local.yml`](../server/local.yml)).
7. Restart Nakama and look for `gold-season-kit 0.1.3 loaded` in the log.

If your Go or Lua code also registers a leaderboard reset hook, check at the first reset that the log shows `season … settled by hook`. If it doesn't, run `season_settle` from a scheduled job after each reset (see [Running it](#running-it)).

**C. You already have a TypeScript or JavaScript module.** Nakama won't load two entry files, so merge the kit into your module:
1. Copy `server/src/*.ts` (except `main.ts`) and `server/config/seasons.json` into your project, keeping `config/` one folder above `src/` or fixing the import in `config.ts`. Your bundler must inline JSON imports (`@rollup/plugin-json` in this repo's [`rollup.config.mjs`](../server/rollup.config.mjs)).
2. Add the kit's lines from [`main.ts`](../server/src/main.ts) to your own `InitModule`: `ensureLeaderboards(...)`, every `initializer.registerRpc(...)`, `initializer.registerLeaderboardReset(onLeaderboardReset)`, the two storage guards (`initializer.registerBeforeWriteStorageObjects(beforeWriteStorageObjects)` and `initializer.registerBeforeDeleteStorageObjects(beforeDeleteStorageObjects)`), and `settleOnStartup(...)`. **Don't leave out the storage guards**: without them players can create their own rewards and claim them. Keep each `registerRpc` a direct statement in `InitModule`'s body: Nakama finds handlers by reading that function's source, and registration inside an `if`, a loop or a helper fails at startup.
3. If you already register a leaderboard reset function, don't register a second one: call `onLeaderboardReset(ctx, logger, nk, leaderboard, reset)` from yours. It ignores leaderboards that aren't the kit's. The same goes for before-hooks on storage writes or deletes: Nakama keeps one of each, so call `beforeWriteStorageObjects` / `beforeDeleteStorageObjects` from yours and pass on what they return. **This includes Go and Lua modules**: a `BeforeWriteStorageObjects` or `BeforeDeleteStorageObjects` hook registered there replaces the kit's, and players can then forge rewards. Refuse the collections listed under [What the module stores](api.md#what-the-module-stores) in yours.
4. Run the kit's tests in its own folder (`npm test`) before and after you change kit files.
5. Keys, session lifetimes and dev mode come from your own Nakama config, as in path B (steps 5 and 6).

## 2. Add the client

**Godot 4.** Follow the [Godot guide](godot-guide.md): it installs the Nakama Godot client v3.4.0 and the `season_kit` addon, then walks through every call with GDScript. `SeasonKitClient` wraps every RPC; `SeasonKitPanel` is a ready-made season screen you can drop in or use as an example.

**Any other engine** (Unity, Unreal, JavaScript, Defold…). Use your engine's Nakama client and call the RPCs by name; the [API reference](api.md) has every input, output and error. A minimal flow in pseudo-code:

```text
session = authenticate(device id)
rpc("season_submit", {"gold": earned})          # at the end of each round
info    = rpc("season_info")                     # when the season screen opens
for r in info.pending_rewards: show claim button -> rpc("season_claim", {"reward_id": r.reward_id})
daily   = rpc("daily_status")                    # when the game opens
if daily.can_claim: show daily button -> rpc("daily_claim")
```

## 3. Wire it into your game loop

The kit counts one number per player per season, called `gold` in the API. It can stand for anything your game awards: coins, points, wins, distance. Rename it in your UI; the API field stays `gold`.

| When | Call | What to show |
| --- | --- | --- |
| Player logs in | `daily_status` | A daily reward button or popup if `can_claim`. Use `streak_expires_at` for "claim within 5h to keep your streak". |
| End of a round | `season_submit {"gold": n}` | The new `score` and `rank`. |
| Season screen opens | `season_info` | Countdown to `ends_at`, the top list, the player's rank, and Claim buttons for `pending_rewards`. |
| Player taps Claim | `season_claim` / `daily_claim` | The new `balance`. |
| Notification arrives with code 100 | (none) | Optional "Season ended, you placed #3" message; the reward is already in `pending_rewards`. |

Rewards go into the player's Nakama wallet. Read the balance with your client's `get_account` call (the `wallet` field), and spend it with your own server code, for example an RPC that calls `nk.walletUpdate` with a negative amount. The kit doesn't include a shop.

**Countdowns:** use `server_time` from the responses, not the device clock, which players can change. The Godot addon's `server_now()` and `seconds_until()` do this.

**Retries:** retry `season_claim` and `daily_claim` freely, and treat code 6 ("already claimed") as success. Never retry `season_submit` automatically; refresh with `season_info` instead.

## Trust and cheating

`season_submit` trusts the amount the client sends, within `submit.min_gold` to `submit.max_gold` and at most once per `submit.min_interval_ms`. That stops a modified client from posting 1,000,000, but not from posting the maximum every interval. Before launch:

- Set `max_gold` to the most a player can honestly earn in one round, and `min_interval_ms` to your shortest possible round. This caps any cheater's lead.
- If your rounds run on the server (Nakama authoritative matches), skip `season_submit` from the client: call `nk.leaderboardRecordWrite(seasonId, userId, username, amount, 0, undefined, 'increment')` from your match code, with `seasonId = activeSeason(ctx.env, getConfig()).id` (from `config.ts`, so dev mode uses the test season), as [`season.ts`](../server/src/season.ts) does. Settlement and rewards work the same.
- Delete a cheater's record for the current season on the Nakama console's Leaderboards page before the season ends. Rewards already given can't be taken back automatically.

## Going live

Before real players connect:

1. Change every key and password: server key, http key, console login, database password, and the three signing keys (`session.encryption_key`, `session.refresh_encryption_key`, `console.signing_key`). The defaults are public, and anyone who knows the session signing keys can log in as any player. With this repo's Docker setup they are all in `.env`; on your own Nakama, in its config. Nakama logs `insecure default parameter value` at startup for each one left unchanged: check that there are none. The Docker setup passes keys to Nakama as command-line arguments, which other users on the same host can see with `ps`, so run it on a host only you control.
2. Keep `DEV_MODE=false`. Check that `hello` returns `"dev_mode": false`.
3. Start production on a fresh database. A database that ran in dev mode keeps test-season rewards (still claimable), shifted daily-reward dates that can block claims, and the `gold_season_test_v1` leaderboard.
4. Put a TLS reverse proxy (Caddy, nginx, a cloud load balancer) in front of port 7350 and connect clients over `https`. Keep the console port (7351) private.
5. Put the new server key, host, port and scheme in your game client.
6. Back up the Postgres database. Wallets, rewards and claims live there.
7. Decide when your first season should end, and set `reset_cron` before players start scoring.

## Running it

**Resets** happen on their own. At each reset the log shows `season gold_season_v1:<end time> settled by hook: N participants, M rewarded`.

**After a restart** the module settles the latest ended season and the four before it, if they aren't settled yet (`startup season check gold_season_v1: settled`, and `settled late by the startup catch-up` for earlier ones). Each reset does the same, so a season missed while Nakama was restarting is settled at the next reset. If Nakama was down for more than five resets, or you don't want to wait, settle by hand:

```bash
curl -X POST "https://your-server/v2/rpc/season_settle?http_key=$NAKAMA_HTTP_KEY&unwrap" -d '{}'
curl -X POST "https://your-server/v2/rpc/season_settle?http_key=$NAKAMA_HTTP_KEY&unwrap" \
  -d '{"leaderboard_id":"gold_season_v1","expiry":<that season end time>}'
```

Season end times are every `reset_cron` time since the leaderboard was created (one week apart by default). Double-check the number: a mistyped end time returns `"empty"` instead of an error. Running `season_settle` on a settled season is harmless, so a scheduled job that runs `season_settle {}` a minute after each reset is a cheap safety net.

**Errors to watch for in the log:** `settlement failed in reset hook` and `startup season check … failed`. Both mean "run `season_settle`".

**Upgrading the kit:** replace `server/src` (keep your `seasons.json`), rebuild, restart. Read the [changelog](../CHANGELOG.md) first. Data from earlier versions stays valid unless the changelog says otherwise.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| Nakama exits at startup: `invalid config/seasons.json: …` | A value is out of range; the message names it. See [Configuration](configuration.md). |
| Nakama exits: `leaderboard … already exists with different settings` | You changed `reset_cron` but not the id. Give the season a new `leaderboard_id`. |
| `RPC function not found` (code 5) | The module isn't loaded: check `js_entrypoint` and the log for `gold-season-kit … loaded`. |
| `a player session is required` (code 7) | You called a player RPC with the http key. Use a player session. |
| `Auth token or HTTP key required` (code 16) | No session token, or it expired. Authenticate again. |
| `wait before submitting again` (code 8) | Submits came faster than `min_interval_ms`. Submit once per round. |
| `season_info` shows the per-minute season (`gold_season_test_v1`) | The server runs with `DEV_MODE=true`. |
| A season ended but nobody got rewards | The reset was missed (restart near the reset). Run `season_settle {}`. |
| Countdown is off by hours | The client uses the device clock. Use `server_time`. |
| `rank` is `null` | Nakama is rebuilding its rank cache after a restart. It fills in within moments. |
