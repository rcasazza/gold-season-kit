# Server API reference

Every RPC the module registers, with its input, output and errors. The examples are responses from a local server, with times changed to the default Monday schedule. Use this page when you call the kit from a client other than the Godot addon (Unity, JavaScript, curl), or when you want to know exactly what the addon's methods return.

- [Calling an RPC](#calling-an-rpc)
- [Errors](#errors)
- [Seasons](#seasons): [season_info](#season_info), [season_submit](#season_submit), [season_claim](#season_claim), [season_settle](#season_settle)
- [Daily rewards](#daily-rewards): [daily_status](#daily_status), [daily_claim](#daily_claim)
- [Other](#other): [hello](#hello), [dev_set_day_offset](#dev_set_day_offset)
- [Notifications](#notifications)
- [What the module stores](#what-the-module-stores)

## Calling an RPC

All RPCs take a JSON object (or nothing) and return a JSON object. All times are unix seconds, UTC.

**From a player client.** Authenticate with any Nakama method, then call the RPC with the session. With a Nakama client SDK:

```gdscript
var result = await client.rpc_async(session, "season_submit", JSON.stringify({"gold": 12}))
var data = JSON.parse_string(result.payload)
```

Over plain HTTP, add `?unwrap` so the body is the raw JSON object (without it, Nakama expects the object JSON-encoded as a string and returns `{"payload": "<string>"}`):

```bash
curl -X POST "http://127.0.0.1:7350/v2/rpc/season_submit?unwrap" \
  -H "Authorization: Bearer $SESSION_TOKEN" -d '{"gold":12}'
```

**From your own server or a script.** Use the runtime http key instead of a session: `?http_key=<NAKAMA_HTTP_KEY>&unwrap`. Only `season_settle` and `hello` accept this. The player RPCs answer `7 a player session is required`, because they act on the caller's own account (`dev_set_day_offset` answers `7 dev mode is off` to everyone while dev mode is off).

**Who can call what.**

| RPC | Player session | http key | Notes |
| --- | --- | --- | --- |
| `season_info` | yes | no | |
| `season_submit` | yes | no | one call per `submit.min_interval_ms` per player |
| `season_claim` | yes | no | |
| `season_settle` | no | yes | |
| `daily_status` | yes | no | |
| `daily_claim` | yes | no | |
| `hello` | yes | yes | smoke test |
| `dev_set_day_offset` | yes | no | only when `DEV_MODE=true` |

## Errors

An error response has a gRPC status `code` and a `message`; over HTTP it also has a matching status:

```json
{"code": 3, "error": "gold must be an integer from 1 to 50", "message": "gold must be an integer from 1 to 50"}
```

| Code | HTTP | Meaning |
| --- | --- | --- |
| 3 | 400 | Invalid input. The message names the problem. |
| 5 | 404 | Not found (a reward id that isn't the caller's, or an unknown RPC). |
| 6 | 409 | Already claimed. Safe to treat as success after a retry. |
| 7 | 403 | Not allowed for this caller (see the table above). |
| 8 | 429 | `season_submit` called again too soon. |
| 13 | 500 | Unexpected server error. Check the Nakama log. |
| 16 | 401 | No session or http key, or the session expired. |

Input errors that every RPC shares:

| Message | Cause |
| --- | --- |
| `payload must be valid JSON` | The body isn't JSON. |
| `payload must be a JSON object` | The body is JSON but not an object, for example `[1]` or `5`. |
| `unknown field: <name>` | A field the RPC doesn't take. Typos fail instead of being ignored. |
| `payload too large` | Over 4,096 characters. |

An empty body counts as `{}`.

## Seasons

A season is a Nakama leaderboard that resets on a cron schedule (weekly by default). Scores only go up during a season. When it resets, every player who scored gets a reward entry by final rank; see [Season end and rewards](../README.md#season-end-and-rewards).

### season_info

The current season for the caller: times, their standing, the top players and their unclaimed rewards. Call it when your season screen opens.

**Input:** none.

**Output:**

```json
{
  "season_id": "gold_season_v1",
  "starts_at": 1797206400,
  "ends_at": 1797811200,
  "server_time": 1797459279,
  "me": {"rank": 4, "score": 87},
  "top": [{"rank": 1, "user_id": "2632…", "username": "Ann", "score": 140}],
  "pending_rewards": [
    {"reward_id": "gold_season_v1:1797206400", "season_id": "gold_season_v1", "ends_at": 1797206400,
     "rank": 1, "score": 12, "gold": 500, "currency": "gold"}
  ]
}
```

| Field | Meaning |
| --- | --- |
| `season_id` | Leaderboard id of the active season. |
| `starts_at` | The schedule's previous reset time. In a leaderboard's first period this can be earlier than the leaderboard's creation. `null` only if Nakama reports no previous reset. |
| `ends_at` | When this season ends and rewards are given. |
| `server_time` | The server's clock. Count down with `ends_at - server_time` plus the time since the response, not the device clock. |
| `me` | The caller's `rank` and `score`, or `null` if they haven't scored this season. |
| `top` | The top `info.top_count` players (20 by default), best first. These are Nakama's live ranks, which break ties by who reached the score first. Rewards rank equal scores together, so a tied player's reward rank can be better than their live rank. |
| `pending_rewards` | Unclaimed rewards from ended seasons, newest first, at most 100. Pass a `reward_id` to `season_claim`. The server reads at most 5,000 of a player's rewards, oldest first; a player with more sees the newest of those until some are claimed, and the Nakama log warns. Nothing is lost. |

`rank` can be `null` (here and in `season_submit`) for a moment after a server restart, while Nakama rebuilds its rank cache.

**Errors:** `13 season leaderboard missing` or `13 season has no end time` mean the leaderboard is missing or has no schedule; check the startup log.

### season_submit

Adds points to the caller's score in the active season. Call it once at the end of a round with what the player earned. The server is the only writer: clients can't write the leaderboard directly.

**Input:** `{"gold": n}`, an integer from `submit.min_gold` to `submit.max_gold` (1 to 50 by default).

**Output:** the caller's new total and rank.

```json
{"score": 12, "rank": 1, "season_id": "gold_season_v1", "ends_at": 1797811200}
```

**Errors:**
- `3 gold must be an integer from 1 to 50`
- `8 wait before submitting again`: less than `submit.min_interval_ms` (1,000 ms by default) since the caller's last accepted submit. Nothing was added.

Don't retry a submit automatically after a network failure: if the first one arrived, the retry adds the points twice. Call `season_info` and check the score instead. The Godot addon never retries a submit; after a network failure its result has `"uncertain": true`, and you call `get_season()` to check.

The `gold` limits and the interval stop casual cheating, such as a modified client that sends 1,000,000. They don't stop a player who sends valid amounts as fast as allowed; to stop that, have your game's own server logic decide the amount (see [Integration: trust](integration.md#trust-and-cheating)).

### season_claim

Pays one pending reward into the caller's Nakama wallet. It pays exactly once: the claim record, the reward's removal and the wallet update are one database transaction.

**Input:** `{"reward_id": "<season_id>:<ends_at>"}`, from `pending_rewards` or the [notification](#notifications).

**Output:**

```json
{"reward_id": "gold_season_v1:1797206400", "granted": 500, "currency": "gold", "balance": 510}
```

`balance` is the caller's new wallet balance in that currency, or `null` if Nakama didn't report it.

**Errors:**
- `3 reward_id must look like <season_id>:<end_time>`
- `5 reward not found`: no such reward for this caller. Players can't see or claim each other's rewards.
- `6 reward already claimed`: it was paid before. If you retried after a network failure, treat this as success and refresh.
- `13 reward is invalid`: the stored reward doesn't match what the server recorded for that season (the player's score in it, the amount that score earned, the currency), or is damaged. It isn't paid; the Nakama log says why.
- `14 season is still being settled, try again shortly`: the reward exists but the season's settlement hasn't finished. Settlement normally takes seconds; if it failed, claims retry it (at most once a minute per season, from five minutes after the season ended), as do the next resets and the startup check. Retry the claim later; the Nakama log says what failed. It's also the answer if a settlement re-run keeps rewriting the reward while it's being claimed; nothing is paid, and a retry a moment later works.

### season_settle

Gives out a season's rewards. You normally don't need it: the module settles each season when it ends and, after downtime, at startup. Use it if the Nakama log shows `settlement failed in reset hook` or `startup season check … failed`, or for a season that ended during downtime and isn't the most recent. Running it twice is harmless.

**Caller:** the http key only. A player session gets `7 season_settle is server-only`.

**Input:**
- `{}` settles the most recent ended period of each kit leaderboard.
- `{"leaderboard_id": "gold_season_v1", "expiry": 1797206400}` settles one ended period. `expiry` is that period's `ends_at`.

**Output:** one result per period.

```json
{"results": [{"leaderboard_id": "gold_season_test_v1", "expiry": 1797459300, "status": "already_settled", "source": "hook"}]}
```

| `status` | Meaning |
| --- | --- |
| `settled` | Rewards were created and notifications sent by this call. |
| `already_settled` | Done before; `source` says by what (`hook`, `startup`, `rpc`, or `claim` for a settlement a claim finished after an earlier run failed). |
| `empty` | Nobody scored in that period. |
| `skipped` | The leaderboard has no ended period yet; `expiry` is `null`. |

**Errors:**
- `3 leaderboard_id must be one of: gold_season_v1, …`
- `3 expiry must be the end time of a finished period of gold_season_v1`

The module checks only that `expiry` falls between the leaderboard's creation and its latest reset, not that it is an exact reset time. A mistyped `expiry` finds no scores and returns `"empty"`, which looks like "nobody played". Work end times out from `reset_cron`: with the default Monday schedule they are 604,800 seconds (one week) apart, for example 1797206400 and 1797811200. Each period's end time is also the `ends_at` that `season_info` reported during it.

```bash
curl -X POST "http://127.0.0.1:7350/v2/rpc/season_settle?http_key=$NAKAMA_HTTP_KEY&unwrap" -d '{}'
```

## Daily rewards

One reward per UTC day. Claiming on consecutive days builds a streak; the amounts come from `daily.rewards` (10, 15, 20, 25, 30, 40, 100 by default), and after the last day the streak starts again at day 1. Missing a whole UTC day resets the streak to day 1.

### daily_status

What the caller can claim now and when. Call it to draw a daily-reward button or calendar.

**Input:** none.

**Output:**

```json
{
  "can_claim": true, "claimed_today": false,
  "streak": 0, "next_streak": 1, "next_reward": 10, "currency": "gold",
  "today": "2026-12-16", "next_claim_at": 1797459279, "streak_expires_at": null,
  "server_time": 1797459279, "offset_days": 0,
  "rewards": [10, 15, 20, 25, 30, 40, 100]
}
```

| Field | Meaning |
| --- | --- |
| `can_claim` | `daily_claim` will pay now. |
| `claimed_today` | Already claimed today. |
| `streak` | Current streak length, 0 if none. |
| `next_streak` | Which streak day the next claim is (1-based index into `rewards`). |
| `next_reward` | What the next claim pays, in `currency`. |
| `currency` | The wallet currency daily rewards pay (`daily.currency`). |
| `today` | The server's current UTC date. |
| `next_claim_at` | When the next claim opens: now if `can_claim`, else next UTC midnight. |
| `streak_expires_at` | When the current streak breaks if not claimed (`null` with no streak). Good for "claim within 5h to keep your streak". |
| `server_time` | The server's clock, for countdowns. |
| `offset_days` | Always 0 in production; see [dev_set_day_offset](#dev_set_day_offset). |
| `rewards` | The whole streak table, for a 7-day calendar. |

### daily_claim

Pays today's reward. The streak update and the wallet payment are one transaction, so parallel claims pay once.

**Input:** none.

**Output:**

```json
{"granted": 10, "streak": 1, "currency": "gold", "balance": 10, "today": "2026-12-16", "next_claim_at": 1797465600}
```

`balance` can be `null` if Nakama didn't report it.

**Errors:** `6 daily reward already claimed today`.

## Other

### hello

A smoke test that the module is loaded.

**Input:** none, or `{"name": "Ann"}` (1 to 32 characters).

**Output:** `{"message": "hello Ann", "user_id": "…", "dev_mode": false, "kit_version": "0.1.5"}`. `user_id` is `null` with the http key.

### dev_set_day_offset

Testing only. Shifts the caller's daily-reward date so you can test streaks without waiting. Off unless the server runs with `DEV_MODE=true`; otherwise it always answers `7 dev mode is off`.

**Input:** `{"days": n}` with n from -31 to 400 (absolute, not added to the current offset), and optionally `"reset_state": true` to clear the caller's streak.

**Output:** `{"days": 1, "today": "2026-12-17", "reset_state": false}`.

**Errors:** `7 dev mode is off`, `3 days must be an integer from -31 to 400`, `3 reset_state must be true or false`.

## Notifications

When a season is settled, each rewarded player gets one persistent Nakama notification. Players who are offline receive it the next time they list notifications.

| Field | Value |
| --- | --- |
| `subject` | `Season ended` |
| `code` | `rewards.notification_code` (100 by default) |
| `persistent` | `true` |
| `content` | `{"reward_id", "season_id", "expiry", "rank", "score", "gold", "currency"}` |

Show it however you like; the reward is also in `season_info.pending_rewards` until claimed, so a missed notification never loses a reward. The Godot panel doesn't read notifications; it shows pending rewards from `season_info`.

## What the module stores

Useful if you inspect data in the Nakama console, or to avoid clashing with your own collections.

| Where | Name | Contents |
| --- | --- | --- |
| Leaderboard | `season.leaderboard_id` (`gold_season_v1`) | The weekly season. `season.test_leaderboard_id` too in dev mode. |
| Storage (player, server-only write) | `season_rewards` | Unclaimed rewards, one per season. |
| Storage (player, server-only write) | `season_claims` | Claim records, kept so a reward pays once. |
| Storage (system user) | `season_results` | Snapshot of each settled season: its top 100, and the amount each score earned, which claims are checked against. |
| Storage (system user) | `season_retry` | When a claim last retried a failed settlement. |
| Storage (player, server-only) | `season_ratelimit` | Time of the last accepted submit. |
| Storage (player, server-only write) | `daily` | Streak state. |
| Storage (player, server-only) | `daily_dev` | Dev day offset. Ignored outside dev mode. |
| Wallet | `rewards.currency`, `daily.currency` (`gold`) | Credited with metadata `reason: season_reward` or `daily_reward`, visible in the wallet ledger. |

"Server-only write" is enforced by hooks on Nakama's storage API: a client request that creates, changes or deletes an object in any of these collections is refused with `7 <collection> is written by the server only`, and the attempt is logged with the player's id. Nakama's object permissions alone wouldn't stop a client creating a new object. Clients can still read their own objects where the table says so.

`season_rewards` holds rewards from every kit leaderboard, including the dev test season. Rewards created in dev mode stay claimable, which is one reason to give production a fresh database.
