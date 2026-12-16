# Milestone 6: Gold Rush Lite demo

Status: draft for review. **Done when:**
- T11 passes. It is a manual test: run the demo, play a round, open the panel, claim a reward, stop the server and press a button.
- `docs/demo.gif` is captured: 30 to 60 s showing login, a round, the rank, the per-minute reset, the season reward claim and the daily claim.

## Shape

A separate Godot 4.7 project, `demo/gold_rush_lite/`. Its only job is to feed the season system and show the addon. It uses GDScript only, built-in nodes and shapes drawn in code, and no assets.

```
demo/gold_rush_lite/
  project.godot            autoloads: Nakama, Game; main scene scenes/login.tscn
  addons/season_kit/       committed copy, written by tools/sync_addon.sh
  addons/com.heroiclabs.nakama/, addons/gut/   fetched (gitignored)
  game.gd                  autoload: server config, client, session, SeasonKitClient, scene switching
  scenes/login.tscn/.gd    device login, Retry on failure
  scenes/menu.tscn/.gd     Play, Season, Daily reward, player name, gold balance
  scenes/round.tscn/.gd    the 60 s round
  scenes/season.tscn/.gd   full-screen holder for SeasonKitPanel; Close returns to menu
  round_rules.gd           class RoundRules: pure timing, spawning and scoring logic (unit-tested)
  director.gd              autoload, only active with --record: scripted run for the GIF
  test/                    GUT tests
tools/sync_addon.sh        copies godot/addons/season_kit into the demo; --check fails if they differ
tools/fetch_godot_deps.sh  takes a project dir (default godot/); README runs it for the demo
tools/seed_players.js      fills the leaderboard
tools/record_demo.sh       Movie Maker run plus ffmpeg, producing docs/demo.gif
```

**Why the addon copy is committed:** the clean-checkout path (T12) then needs only the Nakama client fetch. `sync_addon.sh --check` runs in the test script so the copy can't drift.

## Server settings

Defaults are `127.0.0.1:7350`, `defaultkey`, http. Each can be overridden in order:
1. Environment variables `NAKAMA_HOST`, `NAKAMA_PORT`, `NAKAMA_SERVER_KEY` and `NAKAMA_SCHEME`.
2. Then command-line user arguments after `--`: `--host=`, `--port=`, `--server-key=`, `--device-id=`, `--round-seconds=`, `--autoplay`, `--record`.

Invalid values are rejected:
- A port outside 1–65535 falls back to the default and logs a warning.
- `--round-seconds` must be 5–60. It exists for the automated smoke test and the recording; the shipped round is 60 s.

## Login (`login.tscn`)

- **Device id:** a random UUID stored in `user://device_id` on first run, because `OS.get_unique_id()` is empty on the web and shared between test instances. `--device-id=` overrides it.
- **Sign-in:** `authenticate_device_async(id, null, true)`. The username is left to Nakama's random default; the menu shows it.
- **While connecting:** "Connecting to <host>:<port>…".
- **On failure:** the error message and a Retry button. Nothing crashes.
- **On success:** `Game.kit = SeasonKitClient.new(client, session)`, then go to the menu.

## Menu (`menu.tscn`)

- **Header:** the player's name and gold balance, read with `get_account_async` and its wallet. The balance is refreshed when the menu opens and after a claim.
- **Play** starts a round.
- **Season** opens `season.tscn`.
- **Daily reward** button:
  - Shows the state from `get_daily()`: "Daily reward: claim day N (+G)" or "Daily reward: come back in hh:mm:ss".
  - Pressing it calls `claim_daily()`, shows "+G gold, day N", then refreshes the balance.
  - On error it shows the message and re-enables the button.
- **Errors:** every error goes to a status label. All buttons stay usable when the server is down (T11).

## Round (`round.tscn`, `RoundRules`)

- **Map:** an 800×600 arena with border walls, 6 trees (green circles, radius 22) and 5 boulders (grey circles, radius 28), all StaticBody2D. They are placed from a fixed layout, so the map is the same every time.
- **Player:** a CharacterBody2D circle, moved with arrow keys or WASD (input actions added in `project.godot`), at speed 220.
- **Nuggets:**
  - `RoundRules` spawns one every 2.0 s of round time, at t = 2, 4, …, 58, so 29 per round.
  - Each lives 6.0 s and is worth 1, so a round yields at most 29, under the 50 cap.
  - A spawn point is random, must be at least 40 px from an obstacle edge, a wall or another live nugget, and at least 80 px from the player. After 30 failed tries it is skipped and logged.
- **Pickup:** an Area2D overlap. The nugget is removed and `RoundRules.collect(id)` counts it once. Expired or unknown ids don't count.
- **HUD:** time left and gold collected.
- **End of round:** movement stops, then an overlay shows "Round over: N gold".
  - N = 0: "No gold this round, nothing to submit". Buttons: Season, Menu.
  - N > 0: `submit_gold(N)` once.

    | Submit result | Shown |
    | --- | --- |
    | Success | "Rank R, season score S" |
    | Error | the error message, plus a Retry submit button, unless the result is `uncertain`, which says to check the season screen |
    | Rate limited (code 8) | Retry stays available |

    Then the buttons are Season (opens the panel) and Menu.
- **Autoplay** (`--autoplay`): a bot steers toward the nearest nugget, slides along obstacles, and wanders if none. It is used by the smoke test and the recording.
- **Timing:** time comes from `_physics_process` delta, so Movie Maker's fixed frame rate gives the same game.

## Season screen (`season.tscn`)

A full-screen holder: a centered SeasonKitPanel with `setup(Game.kit)`. The panel's `closed` signal returns to the menu.

## Seed script (`tools/seed_players.js`)

- **Accounts:** `node tools/seed_players.js [--count 30] [--submits 1] [--url http://127.0.0.1:7350] [--server-key defaultkey]`. It authenticates devices `seed-player-01..NN`, the same ids every run, so reruns reuse the accounts. Usernames are set to `miner_01..NN` with `PUT /v2/account`.
- **Scores:** each player submits a random 1–50 gold `--submits` times. A player's submits are 1.1 s apart (the rate limit); different players run in parallel, with at most 5 at once.
- **Output:** a summary (players, submits, failures). It exits 1 if any request failed.
- **Errors:** each request has a timeout of 10 s. An unreachable server gives a clear error.
- **Tests:** the core is exported (`parseArgs`, `seed(opts, fetchImpl)`) for unit tests with a fake fetch, and it is also run against the stack.

## Recording (`tools/record_demo.sh`)

Runs the demo with `--record --autoplay --round-seconds=20 --device-id=recording-<time>` in Movie Maker mode (`--write-movie frames/f.png --fixed-fps 30`) against a dev-mode stack, after starting the seed script in the same minute.

The `Director` autoload drives the UI and shows a caption bar for each step:

| Step | Caption |
| --- | --- |
| login | — |
| menu → Play | "Play a round" |
| 20 s autoplay round | "Round shortened for the recording" |
| submit, show rank | — |
| season panel | — |
| wait for the reset | "Waiting for the season reset (sped up)" |
| claim the season reward | — |
| back to the menu, claim daily | — |

The Director prints `SEGMENT <name> <frame>` lines. The script uses them to speed up the wait segment 8× with ffmpeg. The output is `docs/demo.gif`: 800×600 scaled to 640 wide, 12 fps, palette-optimized, aiming for 30–60 s and under 10 MB.

## Tests

- **GUT unit tests:**
  - RoundRules:
    - the spawn schedule (exact times, 29 spawns, none at 0 or 60);
    - lifetime expiry at exactly 6 s;
    - collect once, expired, unknown and double collect;
    - spawn-point constraints over 1,000 seeded draws;
    - the skip after 30 failed tries;
    - round end at exactly the duration.
  - Config parsing: env, arguments, invalid port and round seconds, defaults.
  - Round end with a fake kit: 0 gold, success, error with retry, uncertain, rate limited.
  - Menu daily button states with a fake kit.
  - Login failure, then Retry.
- **Smoke test against the stack** (`tools/smoke_demo.sh`): a headless run with `--autoplay --round-seconds=5 --smoke`. It logs in, plays, submits, opens the panel, claims daily and exits 0 or 1.
- **Seed script:** unit tests with node:test and a fake fetch (argument parsing, spacing, concurrency limit, failure exit code), plus a run against the stack.
- **`sync_addon.sh --check`:** run in the test script.
- **T11:** run by hand by the user. Everything it covers is also covered automatically: the smoke test, plus panel and menu error tests that use a fake client which is "down".

## Known limits

- The demo has no audio, art or settings. It is a test harness that looks presentable, not a game.
- The recording needs a display: Movie Maker doesn't work with `--headless`.

## Changes after design review

1. **Recording time is wall time.** In Movie Maker mode each frame advances game time by 1/30 s, however long it takes to render. The Director sleeps (`OS.delay_msec`) so each frame takes at least 1/30 s of wall time, which keeps game time, network waits and the real reset in step. The recorder:
   - is a Node script, `tools/record_demo.js`, whose pure helpers have node:test tests;
   - reads the measured wait segment and picks the speed-up factor that makes it about 5 s;
   - fails if there are more than 4,000 frames.
2. **Frame counting.** The Director counts frames itself from its first `_process`, and logs `SEGMENT <name> <frame> <wall_ms>`. The recorder checks the segments against the number of PNG files.
3. **Minute alignment.** The recorder waits for second :02 of a fresh minute, runs the seed script (which finishes in about 2 s), then starts Godot. The Director then:
   - checks that the submit's `ends_at` matches the seeded period, and aborts otherwise;
   - after the reset, polls `get_season()` until `pending_rewards` is non-empty, with a 30 s timeout.
4. **Smoke test.**
   - It uses `--round-seconds=10` and `--rng-seed=7`, and fails if it collects 0 gold.
   - Each run uses a new `--device-id`.
   - `tools/smoke_demo.sh` imports the project first.
5. **Scenes freed mid-request.** Scenes check `is_inside_tree()` after every await. Navigation buttons are disabled while a submit or claim is running. A GUT test frees a scene with a fake request still pending.
6. **Server-down speed.** `Game` sets `client.timeout = 3` and `auto_retry_count = 2` (2 attempts). With a stopped container the port refuses connections at once. T11's server-down step should show an error within about 6 s.
7. **Expired sessions.** `Game` listens for `kit.session_expired` and returns to login with "Session expired".
8. **Bot and pickups.**
   - When blocked, the bot pushes sideways (tangential push).
   - If it moves less than 10 px in 0.5 s it is stuck, and it switches to another nugget or wanders for 0.7 s.
   - Spawn clearance is obstacle radius + nugget radius (10) + player radius (14) + a 16 px margin.
   - Pickups that arrive after the round ends are ignored.
9. **Matching the spec.**
   - After a successful submit, or a round with no gold, the season panel opens automatically after 2 s, as the spec says.
   - After an error the round screen stays, with Retry, Season and Menu.
   - The round gives 29 nuggets (at t = 2…58). That is within the spec's "at most 30", so the cap holds.
10. **An honest GIF.**
    - A caption says "Leaderboard seeded with 30 bot players".
    - The recording seeds scores of 1–15 (`--min 1 --max 15`), so the demo player's rank means something.
    - `--username=demo_player` is set through `update_account_async`.
    - The window is pinned to 800×600 with `allow_hidpi=false`, so a Retina Mac doesn't double the frame size.
11. **Seed script.**
    - Device ids are checked: 10–128 characters.
    - The username update finishes before the first submit. A 409 (name taken) is logged, and seeding continues without the custom name.
    - The 1.1 s spacing between submits is measured from the end of the previous response.
12. **Two instances.** `--profile=NAME` stores `user://device_id_NAME`, so a second instance gets its own account. `--device-id` still overrides it.
13. **Addon copy.** `.uid` files are compared too, and the README says to edit only `godot/addons/season_kit`. A `SEASON_KIT_ROOT` override lets a test make the copy drift and check that `--check` exits 1.
14. **Dependency script.** `fetch_godot_deps.sh` takes the project folder (already done). A clean-clone T12 run is part of milestone 7.
15. **Wallet and balance.** The wallet is parsed from the account's JSON string. A null `balance` falls back to re-reading the account.
16. **Extra tests:**
    - the recorder's helpers (segment parsing, filter building, speed-up factor);
    - session expiry;
    - scene switching while a request is running;
    - a round length that isn't a multiple of 2 (for example 5 s: spawns at 2 and 4).

## Results

**Tests**
- Demo GUT suite (`tools/test_demo.sh`): 56 tests, all passing, with no orphans and no engine errors. They cover:
  - `RoundRules`: spawn timing, round lengths that aren't a multiple of 2, expiry, double collects, collecting after the end, 1,000 random spawn checks, giving up after 30 tries;
  - settings parsing, including invalid values;
  - wallet parsing and device-id profiles;
  - session expiry, and an old kit that can't log the player out;
  - `Game.run` delivering to live scenes and skipping freed ones;
  - login, menu and round scenes against a fake client: success, errors, retry, uncertain submit, double presses, scenes freed mid-request, stale-status backoff, errors clearing;
  - a real 10 s autoplay round;
  - Director helpers.
- Node tests (`node --test tools/test/`): 26, all passing. They cover:
  - seed script arguments and failures (taken name, 401, 429, unreachable server), the 5-player concurrency cap and submit spacing;
  - recorder alignment, segment checks, speed-up, the ffmpeg filter and the dev-mode guard;
  - `sync_addon --check` failing on an edited file, an extra file or a changed `.uid`.
- Line coverage:
  - `seed_players.js`: 96%.
  - `record_demo.js`: 67%. The uncovered lines are the process and ffmpeg I/O in `main`, which the real recording runs exercise.
  - There is no coverage tool for GDScript. Every public function and every scene callback has a test.

**Runs against the stack (port 7450, dev mode)**
- The smoke test passed: login, a 10 s round, submit, the panel and the daily claim.
- Smoke against a closed port exits 1 with a clear reason.
- Seeding 30 players with 60 submits gave 0 failures. Seeding against a closed port exits 1.
- The recording passed 4 times. The final `docs/demo.gif` is 41.7 s, 0.4 MB and 640 px wide. It shows:
  - login and the menu (gold 0);
  - the round, then rank 14;
  - the season panel;
  - the reset, sped up 6x;
  - a 75-gold reward claim and a 10-gold daily claim (gold 85).

**Code review:** 7 findings, all fixed.
1. Important: the recorder could delete an account and seed bots on a server without dev mode. It now refuses unless `dev_set_day_offset` succeeds.
2. The menu polled once a second for a daily status that stayed stale. It now backs off from 5 s to 60 s.
3. An old kit's `session_expired` could log the player out of the new session.
4. The Director waited on success-only signals. It now waits for the claim's result, success or error.
5. Setting `client.timeout` did nothing. The timeout is now passed to `create_client`.
6. Error messages on the menu stayed after a successful refresh.
7. The autoplay bot jittered at its start point.

**Found while recording:** the live rank (Nakama's position) and the reward rank (ties share a rank) can differ. This is documented under Known limits in the README.

**Not done here:** T11 is manual, for the user. Godot 4.8 is untested.
