# Changelog

## Unreleased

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
