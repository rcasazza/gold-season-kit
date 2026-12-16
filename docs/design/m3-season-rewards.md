# Milestone 3 design: season end and rewards

Goal: when a season period ends, the kit snapshots the results, gives each player a reward entry, notifies them, and lets them claim the gold into their wallet exactly once. A period that ended while the server was down is still settled. Done when T6 (settlement), T7 (claims), T8 (unit tests incl. the duplicate guard) and T10 (missed reset) pass.

APIs from nakama-common v1.50.0 typings; behavior from Nakama v3.43.0 source where marked.

## Config additions (`seasons.json`)

```json
"rewards": {
  "currency": "gold",
  "tiers": [
    { "max_rank": 1, "gold": 500 },
    { "max_rank": 3, "gold": 300 },
    { "max_rank": 10, "gold": 150 },
    { "max_rank": 50, "gold": 75 }
  ],
  "participation_gold": 25,
  "notification_code": 100
}
```

Validation: `currency` matches `^[a-z0-9_]{1,32}$`; 1 to 20 tiers; `max_rank` integers strictly increasing from 1; tier `gold` integers 1 to 1,000,000, non-increasing down the tiers; `participation_gold` integer 0 to 1,000,000 (0 = none); `notification_code` integer 1 to 10,000 (Nakama reserves codes ≤ 0).

`rewardFor(rank, score, config)`: the first tier whose `max_rank >= rank`; else `participation_gold` if `score > 0`; else 0 (no reward entry).

## Storage

| Collection | Owner | Key | Value | Permissions |
| --- | --- | --- | --- | --- |
| `season_results` | system | `<leaderboard_id>:<expiry>` | `leaderboard_id, expiry, settled_at, participants, rewarded, top` (top 100: rank, user_id, username, score) | read 0, write 0 |
| `season_rewards` | player | same key | `leaderboard_id, expiry, rank, score, gold, currency` | read 1 (owner), write 0 |
| `season_claims` | player | same key | `claimed_at, gold, currency` | read 1, write 0 |

`expiry` is the ended period's expiry (unix seconds) = the reset time. The key is also the `reward_id` the client uses. Expiry is 10 digits until 2286, so keys sort chronologically per leaderboard.

Rewards and claims are separate objects so settlement can safely rewrite a reward entry (same values) without touching claimed state.

## `settleSeason(nk, logger, config, leaderboardId, expiry)` → `"settled" | "already_settled"`

1. Read `season_results/<id>:<expiry>` (system user). If it exists → `already_settled`.
2. List the period's records: `leaderboardRecordsList(id, null, 1000, cursor, expiry)` with `overrideExpiry = expiry` (exact match on `expiry_time`), following `nextCursor` until none. Rank = position in that list (1-based). Nakama's order is score desc, subscore desc, owner id desc, so positions are deterministic. Not taking `record.rank`, because the rank cache for an ended period may be gone.
3. Compute rewards with `rewardFor`.
4. Write reward entries **without** a version (upsert), in batches of 100. Re-running after a crash rewrites identical values; claims live elsewhere, so this cannot re-open a claimed reward.
5. Write the results snapshot with `version: "*"` (create-only). If rejected by the version check, another settlement finished first → `already_settled` and **send no notifications** (the winner sends them).
6. Send one persistent notification per rewarded player (`subject "Season ended"`, `code` from config, `content {reward_id, season_id, expiry, rank, score, gold}`), in batches of 100. A crash between 5 and 6 loses notifications but not rewards; the panel still shows pending rewards. Notification failures are logged, not thrown.

Order rationale: rewards first, marker last, so a crash never leaves a "settled" marker without rewards.

## Triggers

1. **Reset hook** `onLeaderboardReset(ctx, logger, nk, leaderboard, reset)`, registered with `initializer.registerLeaderboardReset`. Ignores leaderboards other than the kit's weekly id and (in dev mode) test id. Calls `settleSeason(…, leaderboard.id, reset)`. Catches and logs every error (a throwing hook is not retried; the catch-up below covers it).
2. **Startup catch-up**, called from `InitModule` after `ensureLeaderboards`: for each kit leaderboard, settle the period ending at `leaderboard.prevReset` if it is set. This covers a reset that passed while the server was down (Nakama's scheduler only schedules future resets, leaderboard_scheduler.go). Errors are logged, never thrown, so a settlement problem cannot stop the server. Only the most recent ended period is caught up automatically.
3. **`season_settle` RPC** (server only: rejects any call with a user id, code 7). Input `{}` → same as the startup catch-up. Input `{"leaderboard_id", "expiry"}` → settles that period (for older missed weeks). `leaderboard_id` must be one of the kit's active ids (else 3); `expiry` an integer `> 0` and `<= prevReset` of that leaderboard (a period that has ended; else 3). Output `{"results": [{"leaderboard_id", "expiry", "status"}]}`.

## `season_claim` (player only)

Input `{"reward_id": "<leaderboard_id>:<expiry>"}`; must match `^[a-z0-9_]{1,64}:[0-9]{1,12}$` (else 3); unknown fields rejected.

1. Read `season_rewards/<reward_id>` owned by the caller. Missing → not found (5) `reward not found`. (Another player's reward id reads the caller's own object, which does not exist, so it is also not found.)
2. `multiUpdate(null, [claim write with version "*"], null, [{userId, changeset {gold: n}, metadata {reason: "season_reward", reward_id}}], updateLedger=true)`. One database transaction (core_multi.go): the claim record and the wallet change succeed or fail together.
3. If `multiUpdate` throws: read `season_claims/<reward_id>`. If it exists → already exists (6) `reward already claimed`. Otherwise rethrow (internal). Checking state instead of the error text keeps this correct whatever message the wrapper produces.
4. Output `{"reward_id", "granted": n, "currency": "gold", "balance": <wallet gold after>}` from `walletUpdateAcks[0].updated`.

## `season_info` changes

`pending_rewards`: the caller's `season_rewards` objects (via `storageList`, up to 100, paged up to 5 pages) that have no matching `season_claims` object (one batched `storageRead`). Each item: `{reward_id, season_id, ends_at, rank, score, gold, currency}`, newest first.

## Tests

**Unit (fake `nk` extended with storageList, multiUpdate in one atomic step, walletUpdate, notificationsSend, records listing by expiry with paging).**

| Area | Positive | Negative and edge |
| --- | --- | --- |
| config rewards | shipped config | tiers empty, 21 tiers, max_rank not increasing, first not 1, gold 0, gold increasing down tiers, participation negative, code 0, bad currency |
| `rewardFor` (T8) | ranks 1, 2, 3, 4, 10, 11, 50; 51 with score → participation | 51 with score 0 → 0; participation 0 configured → 0; rank 0 |
| `settleSeason` | 2 players → 500/300, snapshot, notifications; 120 players → top 100 in snapshot, all rewarded, writes batched; paging across 3 pages; empty period → results with 0 participants, no writes | results exist → already_settled, no writes or notifications (T8 duplicate guard); results create conflict after rewards written → already_settled, no notifications; rerun after crash between rewards and results → same rewards, one set of notifications; notification failure logged, still settled; ties ranked by Nakama order |
| hook | settles kit board | other leaderboard ignored; test board ignored when not in dev mode; settle throws → logged, hook does not throw |
| startup catch-up | settles prevReset period | prevReset missing → skip; error → logged only |
| `season_settle` | `{}`; explicit expiry; second call already_settled | player caller 7; unknown leaderboard 3; expiry 0, negative, string, future (> prevReset) 3; unknown field 3 |
| `season_claim` (T7) | pays gold, writes claim, ledger on, balance returned | second claim 6 with no wallet change; other player's id 5; malformed id 3 (empty, no colon, uppercase, letters in expiry, 13 digits); server caller 7; multiUpdate fails with claim absent → internal rethrown |
| `season_info` | pending lists unclaimed only, newest first; none → [] | claimed reward disappears |
| bundle | registers hook and new RPCs | — |

**E2E (dev mode).**

| ID | Case | Expected |
| --- | --- | --- |
| T6 | A 10, B 5 in a fresh period; C authenticates but does not submit; wait for the reset (+3 s) | `season_settle` with that expiry → `already_settled` (hook settled it); A pending 500 rank 1, B 300 rank 2; C none; A and B each have one persistent "Season ended" notification (`GET /v2/notification`); `season_info.me` null in the new period |
| T7 | A claims; claims again; B claims A's id; B claims own | +500 balance (`GET /v2/account` wallet); 409 code 6 with balance unchanged; 404 code 5; B +300 |
| T7b | A claims a malformed id; A claims a never-existing id | 400 code 3; 404 code 5 |
| T10 | D submits in a fresh period; `docker compose stop nakama` before the reset; start after the reset | after startup, D has a pending reward (startup catch-up) and one notification; `season_settle` twice → `already_settled`; with a player token → 403 code 7 |

T10 needs Docker control, so it runs only when the runner is given `E2E_DOCKER=1` (it calls `docker compose stop/start nakama`).

## Changes after design review (2026-12-16)

Checked against Nakama v3.43.0 source. These override the sections above.

1. **Ties share a rank (competition ranking).** A player's rank is 1 + the number of players with a strictly higher score, so equal scores always get the same tier (scores 10, 7, 7, 5 → ranks 1, 2, 2, 4). The snapshot lists the top 100 by position with these ranks. Rank is computed from the listed scores; `record.rank` is not used (list ranks come from the query position, which does not share ties).
2. **Claims delete the reward.** `season_claim` reads the reward (getting its version), then one `multiUpdate` writes the claim (`version "*"`), **deletes the reward with that version**, and updates the wallet, in one transaction. `pending_rewards` is then simply the caller's `season_rewards` objects, so claimed rewards never crowd out new ones (storageList returns oldest key first; the kit reverses for newest first). Settlement re-runs read the claims for each batch first and skip players who already claimed, so a re-run cannot resurrect a claimed reward.
3. **Deleted accounts.** Storage and notification writes have a foreign key to users, so one account deleted after the season ended fails a whole batch. On a batch failure, settlement retries that batch one item at a time and skips (and logs) items that still fail.
4. **Empty periods write nothing.** A period with no records returns `empty` and writes no marker. (The dev board would otherwise write 1,440 markers a day.) Re-checking an empty period is one cheap list call.
5. **Where settlement came from.** The snapshot stores `source`: `hook`, `startup` or `rpc`. `season_settle` returns `source` for already-settled periods, so tests can prove which path did the work.
6. **Hook timing.** In the hook, `reset` equals the ended period's expiry and `leaderboard.nextReset`; `leaderboard.prevReset` is the ended period's start, so the hook uses only `reset`. At startup, `leaderboardsGetId().prevReset` is the last ended period's expiry.
7. **Valid expiries.** Startup catch-up skips `prevReset <= createTime` (a period that ended before the board existed; `createTime` is unix seconds). `season_settle` with an explicit `expiry` requires `createTime < expiry <= prevReset`; anything else is invalid argument.
8. **`leaderboardRecordsList` limit** must be non-zero (0 or null returns nothing); the runtime has no upper cap, the kit uses 1000 per page and passes the same `overrideExpiry` with each cursor (the cursor is rejected otherwise).
9. **`multiUpdate` conflict message** is `error running multi update: Storage write rejected - version check failed.`; the claim path still decides by re-reading the claim, not by the text.
10. **Known limits (README).** (a) A submit that lands in the last instant before a reset can commit after the hook lists the period and miss its reward. (b) A reset that falls while InitModule runs is seen by neither the scheduler nor startup catch-up; `season_settle {}` settles it. (c) Startup catch-up settles only the most recent ended period, and blocks startup while it runs (InitModule runs before the API starts). (d) Lost notifications after a crash are not resent; rewards are unaffected.
11. **E2E.**
    - Notifications are read with `GET /v2/notification?limit=100` (the default is 1) and filtered by `code` and `reward_id`, so duplicates are caught.
    - T6 waits from `ends_at - server_time`, then polls `season_settle` for that expiry until it reports `already_settled`, and asserts `source: "hook"`.
    - T10 waits until about 15 s before the reset by the server clock, stops Nakama, asserts the stop finished before the reset, waits until the reset has passed, starts Nakama, and asserts the results have `source: "startup"`.

## Changes after code review

- **Claims vs. concurrent settlement.** Two settlement runs for the same period can race a claim and recreate a reward that was already claimed. `season_claim` now deletes such a leftover when it finds an existing claim, and `pending_rewards` filters out rewards that have a claim record. If a re-run rewrites the reward between the claim's read and its update, the claim retries once with the fresh version instead of failing with an internal error.
- **Re-run notifications** go only to players whose reward was written in that run, so players who already claimed get nothing.
- **pending_rewards** reads up to 50 pages (5,000 rewards) and returns the newest 100. Storage lists keys oldest first, so the previous 5-page cap hid the newest rewards.
- **Notifications** leave out `senderId`. Nakama 3.43.0 rejects `null`, even though the typings allow it; e2e T10 caught this. The fake now enforces the same rule.
- **e2e T10** restarts Nakama in a `finally` block.
