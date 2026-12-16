# Milestone 4: daily login reward with a 7-day streak

Status: draft for review. Acceptance test: T9 (project brief).

## Behavior

- A player can claim one daily reward per UTC day.
- Streak days 1 to 7 pay 10, 15, 20, 25, 30, 40 and 100 gold, set in config.
- **Next day:** claiming on the UTC day right after the last claim advances the streak. After day 7, the next consecutive claim is day 1 again.
- **Missed day:** missing one or more UTC days resets the streak to day 1.
- **Same day:** a second claim on the same UTC day is rejected.

## Config (`config/seasons.json`)

```json
"daily": { "currency": "gold", "rewards": [10, 15, 20, 25, 30, 40, 100] }
```

Validation rules, applied at startup like the rest of the config:
- `currency` matches `^[a-z0-9_]{1,32}$`.
- `rewards` holds 1 to 30 integers, each from 1 to 1,000,000. The streak length is `rewards.length`.

## Storage

| Collection / key | Owner | Value | Permissions |
| --- | --- | --- | --- |
| `daily` / `state` | player | `{ last_day: "YYYY-MM-DD", streak: 1..N, claimed_at: unix s }` | read 1 (owner), write 0 |
| `daily_dev` / `offset` | player | `{ days: int }` | read 0, write 0 |

- **Day arithmetic:** days are compared as UTC day numbers, `floor(ms / 86400000)`. The stored `last_day` string is parsed with a strict `^\d{4}-\d{2}-\d{2}$` check plus a round-trip check.
- **Unusable state:** if `last_day` is unparseable, or `streak` is not an integer from 1 to N, the state is treated as "no previous claim" and a warning is logged. The player gets streak 1. The original object version is still used for the write, so a concurrent claim is still detected.
- **The dev offset is per player,** so parallel e2e players don't interfere. It is read only when `DEV_MODE=true`, so a leftover offset has no effect in production.

## Today

```
offsetDays = devMode ? stored offset (0 if none) : 0
nowMs      = Date.now() + offsetDays * 86400000
today      = floor(nowMs / 86400000)
```

`Date.now()` is read once per call, so a call that straddles UTC midnight uses a single "today".

## Claim decision (pure function `nextClaim(state, today, rewards)`)

| Previous state | Result |
| --- | --- |
| none or unusable | can claim, streak 1 |
| `last == today` | already claimed |
| `last > today` (clock moved back, or a lower dev offset) | already claimed; can claim again on day `last + 1` |
| `last == today - 1` | streak `(streak % N) + 1` |
| `last < today - 1` | streak 1 (streak broken) |

The `last > today` row prevents a double payout when the clock moves backwards.

## RPCs

### `daily_status` (player, no input)

Pure read. Returns:

```json
{ "can_claim": true, "streak": 3, "next_streak": 4, "next_reward": 25, "currency": "gold",
  "today": "2026-12-16", "next_claim_at": 1797465600, "server_time": 1797430000,
  "rewards": [10,15,20,25,30,40,100] }
```

- `streak` is the current, still-alive streak: the stored streak if the last claim was today or yesterday (or later, see the clock rule), otherwise 0.
- `next_streak` and `next_reward` describe the next claim, whether that is now or tomorrow.
- `next_claim_at` is the unix time the next claim opens, in real server time (the dev offset is subtracted). It equals `server_time` when `can_claim` is true.

### `daily_claim` (player, no input)

1. Read the state and offset, then compute `nextClaim`. If the result is "already claimed", reject with code 6, `daily reward already claimed today`.
2. Run one `multiUpdate`:
   - **Storage write:** `daily/state` with the version read earlier (`*` when no state existed).
   - **Wallet change:** `+gold` in `daily.currency`, ledger metadata `{reason: "daily_reward", day, streak}`, `updateLedger: true`.
3. **If the update throws:** re-read the state. If it now shows a claim for `today` (or later), a concurrent claim won: reject with code 6. Otherwise rethrow (code 13).
4. Return `{granted, streak, currency, balance, today, next_claim_at}`.

The rejected unknown fields follow the existing `allowKeys` pattern: an empty object, `{}` or `""` is accepted.

### `dev_set_day_offset` (player, `{days}`)

- **Registration:** always registered, because Nakama only finds direct registrations. It rejects with 7 `dev mode is off` unless `DEV_MODE=true`.
- **Input:** `days` is an integer from -3650 to 3650, otherwise code 3. The value is absolute, not added to the previous one, so retries are idempotent.
- **Write and output:** writes `daily_dev/offset` without a version (last write wins). Returns `{days, today}`.
- **Server calls** (no user) are rejected with 7 by `requireUserId`.

## Failure handling

- Storage or wallet errors other than a concurrent claim propagate as code 13. Nothing is partially applied, because `multiUpdate` runs as one transaction.
- No rate limit is needed: one claim per day is enforced by the version check.

## Tests

- **Unit tests:**
  - `nextClaim` across every row, plus 7→1 wraparound, a 1-day reward list, a config shrink (stored streak > N), and day numbers across month and year ends.
  - Date parsing: valid dates, `2026-02-30`, garbage strings, and wrong types.
  - The status and claim RPCs, including the concurrent-claim race and an update error with no claim.
  - Dev offset on and off, a leftover offset ignored in production, and input validation.
  - Config validation for the new section.
  - Bundle: the new registrations.
- **e2e T9 (dev mode, one player):**

  | Dev offset (days) | Claim result |
  | --- | --- |
  | 0 | 10, streak 1 |
  | 0 again | rejected with 409 |
  | 1 | 15, streak 2 |
  | 4 (days skipped) | 10, streak 1 |
  | 5 to 10 | 15, 20, 25, 30, 40, 100; streak 7 at offset 10 |
  | 11 | 10, streak 1 |

  The test also checks `daily_status` before and after claims, wallet totals, five parallel claims paying exactly once, and a lower offset giving "already claimed".
- **e2e in production mode:** `dev_set_day_offset` → 403, and a daily claim works on the real date.

## Known limits

- The day boundary is UTC midnight for everyone, and is not configurable in the MVP.
- If an e2e run crosses UTC midnight, the run can fail, because offsets are relative to the real date. Rerun it.

## Changes after design review

1. **Shrinking the streak length.** A `streak` that is an integer above N is clamped to N. It no longer makes the state unusable, so a same-day claim is still rejected after the config shrinks. Only an unparseable `last_day`, or a streak that is not an integer ≥ 1, counts as "no previous claim".
2. **Dev offset range and reset.**
   - The offset range is now -31 to 400 days, so a dev account can't be locked out for years.
   - `dev_set_day_offset {days, reset_state: true}` also deletes `daily/state`.
   - Known limits: daily state left over from dev-mode testing stays in the database.
3. **Permissions.** Every write sets them explicitly: `daily/state` read 1 / write 0, `daily_dev/offset` read 0 / write 0. Tests assert them, and the e2e checks that a client storage write to `daily/state` is rejected.
4. **Concurrent claims.** When the update fails, the claim re-reads the state. If the version differs from the one it read (or the state now exists where none did), a concurrent claim won: code 6. Otherwise it rethrows. Only `daily_claim` writes `daily/state`, so this check is exact.
5. **Status fields.** Added `claimed_today`, `streak_expires_at` and `offset_days`.
   - `streak_expires_at`: the real time when the current streak breaks, the start of day `last + 2`. It is null when there is no streak.
   - `offset_days`: 0 outside dev mode.
   - The streak shown is clamped to N.
6. **Stored values.** `claimed_at` is real server time. The state and the ledger metadata also record `offset_days`. `day` is the offset-adjusted day that was claimed.
7. **More tests.**
   - Unit tests: an injected clock at 23:59:59.999 / 00:00:00.000; status for every decision row; server callers; bad payloads (null, an array, a string, a fraction, out of range, missing); the re-read throwing after a failed update; a foreign-key failure → 13; coverage ≥ 90% on `daily.ts`.
   - Production-mode e2e: runs against a stack started without `DEV_MODE`, as in milestone 2, using fresh device accounts.
8. **UTC midnight in e2e.** The e2e waits out the 60 seconds around UTC midnight before T9.
9. **Currency.** `daily.currency` is separate on purpose, so a game can pay daily rewards in another currency. The shipped config uses gold for both.
10. **`dev_set_day_offset` order.** It checks dev mode before parsing the payload. When dev mode is on, startup logs a warning that players can shift their own day.

## Changes after code review

- The e2e midnight guard could sleep about 24 hours when a run reached it just after UTC midnight. It now waits only the few seconds needed.
- `reset_state` on a player with no daily state was verified against Nakama 3.43.0: deleting a missing object succeeds. An e2e test now covers it. No code change was needed.
