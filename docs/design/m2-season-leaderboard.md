# Milestone 2 design: season leaderboard

Goal: the weekly season leaderboard exists, players add gold through `season_submit` (validated, capped, rate-limited), and `season_info` shows the season. Done when acceptance tests T1 to T5 pass (T1 auth, T2 ranks, T3 no direct client writes, T4 invalid gold, T5 rate limit).

Facts below were checked against nakama-common v1.50.0 `index.d.ts` and Nakama v3.43.0 source unless marked.

## Config (`server/config/seasons.json`, compiled in)

```json
{
  "season": {
    "leaderboard_id": "gold_season_v1",
    "reset_cron": "0 0 * * 1",
    "test_leaderboard_id": "gold_season_test_v1",
    "test_reset_cron": "* * * * *"
  },
  "submit": { "min_gold": 1, "max_gold": 50, "min_interval_ms": 1000 },
  "info": { "top_count": 20 }
}
```

`config.ts` imports it and runs `validateConfig` once at module load (called from `InitModule`). Invalid config throws, so Nakama refuses to start with a clear message. Rules: ids match `^[a-z0-9_]{1,64}$` and differ; crons are 5 fields; `1 <= min_gold <= max_gold`, both integers, `max_gold <= 1_000_000`; `min_interval_ms` integer `0..60000`; `top_count` integer `1..100`.

## Active leaderboard

`activeSeason(env)` returns `{id, cron}`: the test leaderboard when `DEV_MODE=true`, else the weekly one. All season RPCs use it. In dev mode the weekly leaderboard is still created (so switching modes never needs a migration) but RPCs don't touch it.

## Leaderboard creation (in `InitModule`, via `ensureLeaderboards(nk, logger, env)`)

`nk.leaderboardCreate(id, authoritative=true, 'descending', 'increment', cron, metadata, enableRank=true)`. Values are string literals cast to the `SortOrder`/`Operator` types, because the typings' `const enum`s are not usable here.

**Drift detection.** `leaderboardCreate` on an existing id silently keeps the old settings, and `Leaderboard` objects do not expose the cron. So creation writes `metadata.kit_settings = "authoritative=1;sort=desc;op=increment;cron=<cron>;rank=1"`. After creating, `ensureLeaderboards` reads the leaderboard back with `leaderboardsGetId` and compares `authoritative`, `sortOrder`, `operator` and `metadata.kit_settings` with what it asked for. Any mismatch throws `leaderboard <id> already exists with different settings (...); give it a new id in seasons.json`, so Nakama does not start. (Open point for review: whether `sortOrder` comes back as a number (`Leaderboard.sortOrder: number`) and how `operator` is reported; the e2e run will confirm and the comparison will match the real shape.)

## `season_submit`

Player only (`requireUserId`, code 7 for server calls).

Input: exactly `{"gold": <integer>}`; unknown fields rejected.

Validation (all invalid argument, code 3, message `gold must be an integer from 1 to 50`, built from config):
- missing, `null`, string (including `"5"`), boolean, array, object
- non-integer (`2.5`, `1e-3`), `Infinity` (from `1e400`), `NaN` cannot arrive via JSON
- `< min_gold` (0, -1, -0) or `> max_gold` (51)
- `5.0` is accepted as 5 (JSON cannot tell them apart)

Rate limit (checked after validation, so a bad request does not use up the slot):
1. `storageRead` `{collection: "season_ratelimit", key: "submit", userId}`.
2. If an object exists and `0 <= now - last_ms < min_interval_ms`: reject with resource exhausted (code 8, HTTP 429), message `wait before submitting again`. If `now < last_ms` (server clock moved back), allow, so a clock change cannot lock a player out.
3. `storageWrite` `{value: {last_ms: now}, permissionRead: 0, permissionWrite: 0}` with `version` = the read object's version, or `"*"` (create-only) when none existed. A write rejected by the version check means another submit from the same player won the race: reject with code 8 like step 2. Nakama reports this as a thrown error whose message includes "Storage write rejected" (core_storage.go, `ErrStorageRejectedVersion` mapped to FailedPrecondition). Other storage errors are rethrown as internal (13).
4. Then `leaderboardRecordWrite(id, userId, ctx.username, gold, 0, undefined, 'increment')`.

Ordering: the slot is written before the score. If the score write fails after the slot write, the player waits one interval and retries; the reverse order could let two concurrent submits both score.

Output: `{"score": <total this season>, "rank": <rank or null>, "season_id": "<id>"}`. Rank comes from `leaderboardRecordsList(id, [userId], 1)` `ownerRecords[0].rank` after the write, because the record returned by `leaderboardRecordWrite` is not guaranteed to carry a computed rank. (Review point: confirm rank cache is updated synchronously on write in v3.43.0.)

## `season_info`

Player only. Input must be empty or `{}`.

Reads `leaderboardsGetId([id])` (missing → internal error 13 `season leaderboard missing`) and `leaderboardRecordsList(id, [userId], top_count)`.

Output:
```json
{
  "season_id": "gold_season_v1",
  "starts_at": 1765756800,      // leaderboard.prevReset (unix seconds; 0 before the first reset)
  "ends_at": 1766361600,        // leaderboard.nextReset (unix seconds)
  "server_time": 1765900000,    // now, so the client can correct its clock for the countdown
  "me": {"rank": 4, "score": 30} | null,   // null when the caller has no score this period
  "top": [{"rank": 1, "user_id": "...", "username": "...", "score": 120}, ...],   // up to top_count
  "pending_rewards": []         // filled in milestone 3
}
```

Deviation from the project brief: no "records around me" list. The panel shows the top 20 plus the caller's own rank, which covers the MVP; a haystack call can be added later.

## Shared helpers added

- `config.ts`: load and validate config; `activeSeason(env)`.
- `nakama.ts`: string-literal constants for sort order and operators; `isStorageVersionConflict(err)`.
- `time.ts`: `nowMs()` wrapper so tests can control time.

## Tests

**Unit tests** use an in-memory fake of the `nk` calls used (storage with versions and create-only writes, leaderboard create/get/write with `increment`, records list with ranks, ties ordered as Nakama does: score desc, then subscore desc, then earlier update first; unverified tie rule noted). Coverage target stays at 90% minimum.

| Area | Positive | Negative and edge |
| --- | --- | --- |
| `validateConfig` | the shipped config | each rule violated once; ids equal; non-integer values; boundary values accepted (min=max, top_count 1 and 100, interval 0 and 60000) |
| `activeSeason` | dev on → test id and per-minute cron; off → weekly | env missing |
| `ensureLeaderboards` | creates both with the right arguments, including `enableRank=true`; passes on existing matching board | existing board with different operator, sort, authoritative or `kit_settings` → throws naming the id; `leaderboardsGetId` returns nothing → throws |
| `validateGold` | 1, 50, 25, `5.0` | 0, -1, -0, 51, 2.5, 1e-3, Infinity, "5", "", null, true, [], {}, missing |
| rate limit | first submit; submit after exactly `min_interval_ms`; clock moved back | submit at `min_interval_ms - 1`; version conflict on update; version conflict on first create; other storage error → internal |
| `season_submit` | score accumulates across submits in a period; rank returned; uses active (test) leaderboard in dev mode; username passed | server caller (no userId) → 7; unknown field; invalid gold leaves score unchanged and does not use the rate-limit slot |
| `season_info` | empty board (me null, top []); caller in and outside top 20 (21 players); ties; times from leaderboard | server caller → 7; payload with fields → 3; missing leaderboard → 13 |
| bundle | registers `hello`, `season_info`, `season_submit`; InitModule creates leaderboards | invalid config makes InitModule throw |

**E2E (`tools/e2e.js`, needs `DEV_MODE=true`; season tests skip with a message otherwise).** Each run uses new device ids. Because the test leaderboard resets every minute and older runs may have records in the current minute, the T2 block first waits until just after the next reset (`ends_at` from `season_info` + 1 s), then submits immediately.

| ID | Case | Expected |
| --- | --- | --- |
| T1 | Device auth for A and B | tokens |
| T2 | A submits 10, B submits 5 in a fresh period | A rank 1 score 10; B rank 2 score 5; `season_info` for A shows the same top 2 and `me` |
| T2b | `season_info` times | `starts_at <= server_time < ends_at`, `ends_at - starts_at == 60` in dev mode |
| T3 | A writes the leaderboard directly: `POST /v2/leaderboard/<id>` with `{"score":"1000"}` | rejected (authoritative); A's score unchanged |
| T4 | gold 0, -1, 51, 2.5, `"5"`, missing, extra field | each 400 code 3 with the module's message; score unchanged |
| T5 | Two submits back to back | second 429 code 8; score includes only the first; a submit after 1.1 s succeeds |
| T5b | Five submits in parallel from one new player | exactly one 200, the rest 429; score equals one submit |
| T5c | Server (http_key) calls `season_submit` / `season_info` | 403 code 7 |
| T5d | Invalid gold right after a valid submit is still 400, not 429 | validation runs before the rate limit |

## Out of scope

Reset hook, rewards, claims, notifications (milestone 3); daily rewards (milestone 4).

## Changes after design review (2026-12-16)

Checked against Nakama v3.43.0 source. These override the sections above.

1. **Drift check types.** `leaderboardsGetId` returns `sortOrder` as a number (1 descending, 0 ascending) and `operator` as the lowercase string `"increment"`. The comparison uses those (runtime_javascript_nakama.go L10498, leaderboard_cache.go L37). `leaderboardCreate` on an existing id returns silently and changes nothing, metadata included, so the `kit_settings` check stays.
2. **`starts_at`.** `prevReset` is the cron's last fire time before now, never "0 before the first reset", and it can precede the board's creation. A zero reset value is omitted from the JS object (undefined), so `season_info` reads both with a fallback and fails with internal (13) if `nextReset` is missing for a board that has a cron.
3. **Ties.** Nakama orders equal scores by subscore descending, then owner id descending (bytewise). The unit-test fake follows that.
4. **Rank 0 → null.** Rank is 0 while the rank cache warms up after startup or when ranks are disabled. Both RPCs return `rank: null` in that case; unit tests cover it.
5. **No extra list call in submit.** `leaderboardRecordWrite` returns the post-increment total and a synchronously computed rank (core_leaderboard.go L556-573). `season_submit` uses `record.score` and `record.rank`.
6. **Period key now.** Both RPCs return `ends_at` (the period's expiry, unix seconds). In `season_submit` it is `record.expiryTime`. Milestone 3 keys rewards by `(leaderboard id, expiry)` and settles idempotently, because resets missed during downtime never fire (leaderboard_scheduler.go L153) while old periods stay readable via `overrideExpiry`.
7. **E2E timing.** T2, T5 and T5b each wait for a fresh period first (`ends_at` + 1 s) when fewer than 10 seconds remain, or always for T2 (it needs an empty board). T3 asserts 403, code 7 and Nakama's message `Leaderboard only allows authoritative score submissions.`
8. **Conflict detection.** `isStorageVersionConflict` matches `version check failed` (message in JS: `failed to write storage objects: Storage write rejected - version check failed.`), not the `Storage write rejected` prefix, which permission errors share. `"*"` on an existing object produces the same error.
9. **Notes for the README.** Crons run in UTC. Nakama never deletes old periods' records, and the dev board creates 1,440 periods a day, so `DEV_MODE` is for local testing only.
