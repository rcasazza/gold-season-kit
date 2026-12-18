# Changelog

## 0.1.5 - 2026-12-18

Addon, server and docs release: update both the addon and the server module. Check the panel layout notes below if your game moves or resizes the season panel.

Addon:
- `submit_score(amount)`, the same call as `submit_gold`, for games whose score isn't gold. Method arguments stay untyped on purpose: a typed `int` would turn 5.7 into 5 without a word, and a wrong type would stop the script instead of returning code 3. The docs now give each argument's type.
- Panel: every string the player sees goes through `tr()`, once (the panel turns off Godot's auto-translate on text it has already translated), and a translation with the wrong number of `%s` falls back to English with a warning instead of stopping the panel. A `title` export shows a name such as "Weekly Gold" instead of the leaderboard id, in the header and on the current season's reward rows. Reward rows now show the date their season ended, such as "Rank 3 in Weekly Gold (2026-12-14): 300 gold", so past weeks can be told apart. A missing season id shows "Season" rather than "<null>".
- Panel layout, which may change how it looks in your game: pending rewards scroll, and the panel fits a 320 × 568 portrait screen (long names are cut short with an ellipsis, rows wrap). Its minimum size is now 320 × 480 (was 440 × 560), and the top list's minimum height 120 (was 160). `PendingList` moved into a new `PendingScroll` node: `%PendingList` still works, but the path `Margin/Root/PendingList` is now `Margin/Root/PendingScroll/PendingList`.
- Docs: one account of session refresh (the Nakama client's `rpc_async` never refreshes, so the kit does), and a note that a submit briefly turns off `auto_retry` on the shared client.

Server:
- `submit.min_interval_ms: 0` now turns the rate limit off completely. Before, concurrent submits could still refuse each other with code 8, and every submit wrote a rate-limit record.
- `season_info` logs a warning, on each call, when a player has 5,000 or more unclaimed rewards, the most it reads; the player sees older rewards until some are claimed. Nothing is lost. Documented in the API reference and Known limits.

Docs:
- Known limits: measured settlement times (100,000 players in about 9 seconds) and the startup delay after downtime.
- Godot guide: a Web exports section (tested in Chromium), covering threads, CORS, proxies, https and the device id.
- Contributor sections (tests, addon and demo development, layout) moved from the README to CONTRIBUTING.md.

## 0.1.4 - 2026-12-17

Server fix release: rebuild the server module to get it. The addon's code is unchanged from 0.1.3.

- A claim made while settlement re-runs kept rewriting the reward could fail with a generic error. It now tries up to three times, then answers code 14, "season is still being settled, try again shortly", without paying. A retried claim also checks the rewritten reward again and pays its amount, instead of the amount it read first. If the reward disappears with no claim, the answer is now code 5, "reward not found".
- README: the authorship line now points to the CHANGELOG and design notes for what changed and how it was checked.

## 0.1.3 - 2026-12-17

Docs and demo release. The server module and the addon's code are unchanged from 0.1.2; only the version number and the addon's README differ.

- Godot guide: a new step 3, "Set the player's name", so leaderboards show a chosen name instead of Nakama's random one. `backend.gd` gains `set_player_name()`, which logs in again so new scores carry the new name. Later steps are renumbered.
- README: a "How it compares" section on Nakama's own tournaments, Hiro, Talo and hosted services such as LootLocker.
- Addon README: the example is now a complete scene script. It keeps a device id in `user://` instead of `OS.get_unique_id()`, which doesn't work on Web, checks the login, and no longer calls an undefined `save_session()`.
- Quick start step 2 and `.env.example` now say to set `COMPOSE_PROJECT_NAME` for a second clone on the same machine, before its first `docker compose up`. Before, the README mentioned it only after step 8.
- Godot guide, for beginners: how to make the title scene and set it as the main scene; `PORT` must match `NAKAMA_API_PORT`; download `nakama-3.4.0.zip` and copy only its `addons/com.heroiclabs.nakama` folder; `season_screen.gd` returns to `res://title.tscn` instead of a `menu.tscn` the guide never made; and `backend.gd` sets the Nakama client's log level to errors, because at its default level the client logs every request, including the session token.
- Demo: `game.gd` also sets the Nakama client's log level to errors, so it no longer prints session tokens.

## 0.1.2 - 2026-12-17

Security release: update the server module and your `.env` (see the two **Upgrading** notes below). The Godot addon's code is unchanged.

- **Security: players could create their own season rewards and claim any amount**, and could plant a daily streak before their first claim. Nakama's object permissions stop clients changing the kit's objects but not creating new ones. The module now refuses client writes and deletes in all its collections, and `season_claim` checks each reward against the server's own record of the season (the player's score and what that score earned) before paying.
  **Upgrading:** rewards forged before the upgrade are refused when claimed. For seasons settled by 0.1.1, whose records predate the check, a claim is paid only up to the largest configured reward. A daily streak planted before the upgrade keeps counting until the player misses a day. Seasons settled by 0.1.1 are checked against the reward and currency settings in effect now, so if you changed `rewards.currency` or lowered the largest reward since, unclaimed rewards from those seasons are refused. Check the wallet ledger (`reason: season_reward`) for unusually large payouts.
  If your own Go, Lua or TypeScript code registers a before-hook for storage writes or deletes, it replaces the kit's: see [integration](docs/integration.md) path B step 3.
- Fixed: a database error while writing season rewards could skip those players and still mark the season settled, losing their rewards. Settlement now skips only accounts that were deleted; any other error leaves the season unsettled, and it is retried by a claim of one of its rewards (at most once a minute per season, starting five minutes after the season ends), by the next resets and the startup check (which look back four periods: four weeks for the weekly season, four minutes for the dev test season), or by `season_settle`, whose exact call is logged.
- Security: the Docker setup left Nakama's session, refresh and console signing keys at Nakama's public defaults, with no way to change them from `.env`, so anyone could forge a player's login on a server set up from the docs. They are now `NAKAMA_SESSION_KEY`, `NAKAMA_REFRESH_KEY` and `NAKAMA_CONSOLE_SIGNING_KEY` in `.env`, the going-live checklist covers them, and Nakama won't start if the session and refresh keys are equal or empty.
  **Upgrading from 0.1.1:** your `.env` doesn't have these lines, so the public defaults still apply. Add `NAKAMA_SESSION_KEY`, `NAKAMA_REFRESH_KEY` and `NAKAMA_CONSOLE_SIGNING_KEY` with new random values (see `.env.example`), then run `docker compose up -d`. This logs every player and console user out once.
- Fixed: sessions could not be refreshed. `server/local.yml` set sessions to 2 hours but left refresh tokens at Nakama's default of 1 hour, so players were logged out after 2 hours. Refresh tokens now last 7 days, and the release check requires them to outlive the session.
- Added usage docs: [API reference](docs/api.md), [configuration](docs/configuration.md) and [integration guide](docs/integration.md).
- Added a [Godot guide](docs/godot-guide.md): a step-by-step walkthrough with GDScript examples, all run against a real server by `tools/test_guide.sh`.
- Added a 16:9 thumbnail for the Godot Asset Store (`docs/thumbnail.png`, drawn by `tools/assets/make_thumbnail.py`).

## 0.1.1 - 2026-12-16

**Packaging**
- The addon zip now holds only `addons/season_kit/`, with LICENSE and NOTICE inside the addon folder. Unzipping it, or installing it through the Godot Asset Library, writes nothing else into your project.
- LICENSE starts with a copyright line, which the Asset Library requires.
- Added an icon for the Asset Library (`docs/icon.png`).

No server or addon code changed; only version numbers and the files above.

## 0.1.0 - 2026-12-16

First release.

**Server module (Nakama 3.43.0, TypeScript runtime)**
- Weekly seasons on an authoritative leaderboard, reset at 00:00 UTC every Monday.
- `season_submit` accepts 1–50 gold per call, at most once per second per player.
- Rank rewards paid exactly once. Each season is settled by the reset hook, by a check at startup for a season missed while the server was down, or by the server-only `season_settle` RPC.
- Claims update the wallet in one transaction.
- Daily login rewards with a 7-day streak and no double claims.
- Dev mode adds a 1-minute test season and a day-offset RPC for testing.

**Godot 4 addon**
- `SeasonKitClient`: await-able calls with error codes that never throw, session refresh, and server-clock countdowns.
- `SeasonKitPanel`: a drop-in scene that shows standings, rewards and the daily reward button.
- Download `season_kit-v0.1.0.zip` from the release; it doesn't include the Nakama Godot client.

**Demo**
- Gold Rush Lite, a 60-second single-player round that feeds the season, plus a seed script and the recording tools.

**Tested with**
- Nakama 3.43.0 and Postgres 16.8.
- Godot 4.7.2 and 4.8 with the Nakama Godot client v3.4.0.
- macOS. Linux runs the server tests in CI. Windows is untested.

See [Known limits](README.md#known-limits).
