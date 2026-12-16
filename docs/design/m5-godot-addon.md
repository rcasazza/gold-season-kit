# Milestone 5: Godot 4 addon (SeasonClient and season panel)

Status: draft for review. Done when every method works from a scratch Godot scene against the running server (project brief, milestone 5).

## Compatibility (smoke-tested before design)

- **Tested:** Nakama Godot client v3.4.0 (tag commit 14b7f70) on Godot 4.7.2.stable, against this kit's stack. All of these work:
  - device authentication;
  - RPCs with and without a payload;
  - module errors, which arrive as `NakamaException(status_code = HTTP status, grpc_status_code = module code, message = module message)`;
  - an unreachable server, which gives `status_code 4, grpc -1, "HTTPRequest failed!"`.
- **Not tested:** Godot 4.8. It is not installed locally.
- **Client behavior that affects the design:**
  - `rpc_async` does not refresh the session. An expired token gives HTTP 401.
  - The HTTP adapter retries network failures up to 3 times. A claim whose first attempt reached the server can therefore come back as "already claimed" (409) after a retry.
  - Timeout is 3 s per attempt by default.

## Repository layout

```
godot/                          Godot project for developing and testing the addon
  project.godot                 autoload Nakama; main scene = examples/integration_check.tscn
  addons/season_kit/            the addon (what users copy)
    plugin.cfg
    season_client.gd            class_name SeasonClient
    season_panel.gd / .tscn     class_name SeasonPanel
    README.md
  addons/com.heroiclabs.nakama/ fetched, gitignored
  addons/gut/                   fetched, gitignored
  test/                         GUT unit tests (no server needed)
  examples/integration_check.gd/.tscn   headless check against a running stack
tools/fetch_godot_deps.sh       clones nakama-godot v3.4.0 and GUT v9.7.1 at pinned commits, verifies SHAs
```

The third-party addons are fetched by a pinned script rather than vendored, which keeps the repo small and the licensing simple. Users install the Nakama client as they normally would.

## SeasonClient (`extends RefCounted`)

```gdscript
var sc := SeasonClient.new(nakama_client, session)
var info := await sc.get_season()     # Dictionary
if info.has("error"): show(info.error)
```

**Constructor:** `_init(client, session)` (untyped, so tests can pass a fake). `set_session(session)` takes a refreshed session.

| Method | RPC | Payload | Success signal |
| --- | --- | --- | --- |
| `get_season()` | season_info | `{}` | `season_updated(data)` |
| `submit_gold(amount: int)` | season_submit | `{"gold": amount}` | `score_submitted(data)` |
| `claim_reward(reward_id: String)` | season_claim | `{"reward_id": id}` | `reward_claimed(data)` |
| `get_daily()` | daily_status | `{}` | `daily_updated(data)` |
| `claim_daily()` | daily_claim | `{}` | `daily_claimed(data)` |

**Return values:** every method returns the server's JSON object as a Dictionary.

**Failure handling:** nothing throws. A failure emits `request_failed(message)` and returns `{"error": message, "code": int, "http_status": int}`.

| Situation | Returned |
| --- | --- |
| Module error | the server's message and `code` (3, 5, 6, 7, 8, 9, 13), plus `http_status` |
| Network failure or cancelled request | "Can't reach the server", code 14 (unavailable) |
| HTTP 401 | "Session expired, please log in again", code 16 |
| No session, or a session already expired before the call (checked locally, no request) | code 16, without touching the network |
| Payload that is not a JSON object | "Unexpected server response", code 13 |
| Same method and argument already in flight | "Request already in progress", code 10. Stops double taps from code |
| `submit_gold` with a non-int or < 1 | the server's validation message is not duplicated; only the type is checked locally (code 3) |

**Server clock:**
- `server_offset()` returns `server_time - local unix time` from the last response that carried `server_time`.
- `seconds_until(unix)` uses that offset, so countdowns are right even when the device clock is wrong.

**Static helpers** (unit-tested):
- `format_countdown(seconds) -> "1d 02:03:04" | "02:03:04"`, clamped at 0.
- `parse_result(result) -> Dictionary`.

## SeasonPanel (`extends PanelContainer`, scene `season_panel.tscn`)

**Nodes** (built-in Controls only, `unique_name_in_owner` for lookup):
- SeasonName, Countdown, MyRank, TopList (VBoxContainer inside a ScrollContainer).
- PendingList (one row per reward: Label + Claim button).
- DailyLabel, DailyButton.
- Status (error and info line).
- RefreshButton, CloseButton.

**API:** `setup(season_client)`, `refresh()` (awaitable), signal `closed`, export `top_count_shown := 20`.

**Behavior:**
- **Refreshing:** refreshes when it becomes visible, and after every claim or submit (it listens to `score_submitted`, so a submit from game code also refreshes it).
- **Countdown:** updated once per second from `ends_at` using the server offset. At 0 it re-fetches once. If the server still reports a past `ends_at`, it retries at most every 5 s.
- **Claim buttons:** disabled while their request is in flight.
  - On success: shows "+N gold (balance B)", then refreshes.
  - On "already claimed" (409): refreshes quietly. This covers a retried request that was really paid.
  - On any other error: shows the message and re-enables the button.
- **Daily button:**
  - Can claim: "Claim day N: +G".
  - Claimed today: "Come back in hh:mm:ss", disabled. It counts down to `next_claim_at`.
- **Server down:** the status shows "Can't reach the server". Every button stays usable so the player can retry.
- **Theme:** theme overrides are left to the developer, who sets `theme` on the panel or a parent.

## Tests

- **GUT unit tests** (headless; a fake client returns canned results or exceptions):
  - **SeasonClient:** every method sends the right RPC id and payload, returns the parsed data and emits the right signal. Also covered:
    - each failure row above;
    - the in-flight guard, including that a different reward id is still allowed;
    - session checks;
    - offset tracking.
  - **Helpers:** `format_countdown` boundaries (0, 59, 3599, 86399, 86400, negative), and `parse_result` with bad payloads.
  - **SeasonPanel**, driven with the fake client:
    - shows top N and "my rank";
    - pending rows;
    - claim disables its button, then refreshes;
    - error shows status and re-enables;
    - 409 refreshes;
    - daily button states;
    - countdown triggers one re-fetch at 0;
    - empty leaderboard;
    - null rank.
- **Integration check** (`examples/integration_check.gd`, headless, against the stack in dev mode):
  1. Authenticate a new device.
  2. Call `get_season`, `submit_gold`, `get_daily`, `claim_daily` and a second `claim_daily` (expects the code 6 error).
  3. Wait for the per-minute reset, then `get_season` shows a pending reward and `claim_reward` pays it.
  4. Point a client at a closed port: the error comes back as a Dictionary.
  5. Load the panel scene with real data, and confirm it fills in without script errors.
- **Coverage:** GDScript has no coverage tool. The test list above maps every public method and every row of the failure table to a test.

## Known limits

- **Pinned client:** client 3.4.0 is tagged for Godot 4.4, and 4.8 is untested.
- **Panel layout:** the panel is functional, not styled. It is meant as a starting point.

## Changes after design review

1. **`submit_gold` is never retried by the adapter.** A retry after a timeout could add the gold twice.
   - How: `auto_retry` is read synchronously when the request starts, so `submit_gold` sets `client.auto_retry = false` and restores it with `call_deferred`, after the request has started.
   - A network failure on submit returns `uncertain: true` and the message "Score may not have been saved; check your rank".
   - Claims keep retries, because the server rejects duplicates.
2. **Freed panel.** The panel never awaits SeasonKitClient. It fires requests and renders from the client's signals. Godot drops those connections when the panel is freed, so a late response is harmless. A GUT test frees the panel mid-request.
3. **Overlapping reads.** `get_season` and `get_daily` coalesce: a second call while one is in flight awaits the same result and doesn't emit twice. The in-flight guard (code 10) applies only to claims and submit with the same argument. The panel ignores code 10.
4. **Session expiry.**
   - Before each call, if `would_expire_in(60)` and the refresh token isn't expired, the client refreshes with `session_refresh_async`, updates its session and emits `session_refreshed(session)` so the game can save it.
   - On HTTP 401 it refreshes once and retries once. This is safe because the server did nothing.
   - If the refresh fails, it emits `session_expired` and returns code 16.
   - There's no local "expired" pre-check that blocks the call, so a wrong device clock can't lock a player out.
5. **Countdown at zero.** The panel re-fetches at 0 plus 1–5 s of random jitter, and again 15 s later to pick up rewards. A response that still shows a past `ends_at` backs off 5 s → 60 s. Nothing ticks while the panel is hidden.
6. **Numbers and nulls.** Numbers are cast with `int()`. A null `balance` or `rank` shows as "–". Labels use the response's `currency`, not "gold".
7. **Daily countdown.** It re-fetches at `next_claim_at`. The panel shows "streak ends in …" from `streak_expires_at`. A daily claim that gets 409 refreshes quietly.
8. **Error mapping:**

   | Response | Mapped to |
   | --- | --- |
   | `status_code` < 100 with grpc -1, any HTTP status ≥ 500 with grpc -1, or a non-JSON body | 14 "Can't reach the server" |
   | Cancelled request | 1 "Request cancelled" |
   | Status 200 with a non-object payload | 13 "Unexpected server response" |

   The panel shows "Loading…" while requests run, because the adapter makes 3 attempts in total and that can take about 9 s.
9. **Payloads** are always JSON strings; the no-input RPCs send `"{}"`.
10. **Test doubles.** The fake client returns real `NakamaException` objects and objects with a `payload` field, like `ApiRpc`. SeasonKitClient uses duck typing (`is_exception()`) and names no Nakama class, so it parses even if the Nakama addon is missing.
11. **Names and headless runs.**
    - Classes are named `SeasonKitClient` and `SeasonKitPanel`.
    - The test runner imports the project headlessly (`--import`) before GUT.
    - The integration scene exits with code 1 on failure.
12. **Panel lifecycle.**
    - `setup()` refreshes right away if the panel is visible and ready, and otherwise on `ready` or when it becomes visible.
    - Before data arrives, the panel shows "Loading…" and disables the buttons.
    - There is no `@tool`.
13. **Godot version.** The README pins the tested version as Godot 4.7.2 with client v3.4.0. Godot 4.8 is still untested.
14. **Dependencies and licensing.**
    - `plugin.cfg` points at a minimal `plugin.gd` (an EditorPlugin that does nothing).
    - The addon README tells users to install the Nakama client from its GitHub release v3.4.0, not the older Asset Library build.
    - The kit doesn't redistribute the Nakama client. `fetch_godot_deps.sh` is used for the dev project and, in milestone 6, for the demo.
15. **Extra tests:**
    - claim id negatives (empty, malformed; another user's id in integration);
    - submit boundaries (0, 1, 50, 51), and a 429 on a quick second submit;
    - a retry-caused 409 through the fake;
    - a double tap, and coalesced reads;
    - a 401 then refresh, and a failed refresh;
    - clock skew;
    - `parse_result` with `"null"`, an array, `""` and float fields;
    - the integration check uses an invalid token and a server that is down and then comes back.

## Implementation notes and changes after code review

- **Status line.** Found by a panel test: a success message ("+500 gold") was wiped by the refresh that followed the claim. Status messages now have a kind. New data clears loading and error messages, but keeps info messages until the next refresh.
- **Coroutines.** GDScript refuses to use a coroutine's return value without `await`, but calling one as a plain statement is allowed. The panel relies on that to send requests without awaiting them.
- **Real client types.** The real `NakamaClient.rpc_async` is typed, so it rejects a fake session. Tests of SeasonKitClient's wiring into the real client use a real `NakamaSession`.
- **Code review fixes:**
  - The daily button stays busy while its claim runs, even if a status refresh lands in the meantime.
  - The no-retry submit is now verified against the real NakamaClient and its HTTP adapter: the submit starts with 0 retries, retries are back on afterwards, and reads and claims keep 3.
  - The fetch script reports a clone that fails.
