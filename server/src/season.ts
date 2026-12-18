import { requireUserId } from './auth';
import { MAX_PENDING_READ, pendingRewards } from './claim';
import { activeSeason, getConfig, KitConfig } from './config';
import { Code, rpcError } from './errors';
import { isStorageVersionConflict, OVERRIDE_INCREMENT, rankOrNull } from './nakama';
import { allowKeys, JsonObject, parseObjectPayload } from './payload';

export const RATE_LIMIT_COLLECTION = 'season_ratelimit';
export const RATE_LIMIT_KEY = 'submit';

export function validateGold(input: JsonObject, config: KitConfig): number {
  const gold = input.gold;
  const min = config.submit.min_gold;
  const max = config.submit.max_gold;
  if (typeof gold !== 'number' || gold % 1 !== 0 || gold < min || gold > max) {
    throw rpcError(Code.INVALID_ARGUMENT, 'gold must be an integer from ' + min + ' to ' + max);
  }
  return gold;
}

// Claims the caller's submit slot, or throws resource exhausted (HTTP 429) if the last
// submit was less than min_interval_ms ago or a concurrent submit won the race.
// The slot is a system-only storage object written with a version check. With
// min_interval_ms 0 there is no limit, so the slot is neither read nor written: concurrent
// submits can't refuse each other.
export function takeSubmitSlot(nk: nkruntime.Nakama, userId: string, nowMs: number, config: KitConfig): void {
  const interval = config.submit.min_interval_ms;
  if (interval <= 0) {
    return;
  }
  const existing = nk.storageRead([{ collection: RATE_LIMIT_COLLECTION, key: RATE_LIMIT_KEY, userId: userId }]);
  const current = existing && existing.length > 0 ? existing[0] : null;

  if (current) {
    const last = Number(current.value && current.value.last_ms);
    const elapsed = nowMs - last;
    // A negative elapsed time means the server clock moved back: allow rather than lock out.
    if (elapsed >= 0 && elapsed < interval) {
      throw rpcError(Code.RESOURCE_EXHAUSTED, 'wait before submitting again');
    }
  }

  try {
    nk.storageWrite([
      {
        collection: RATE_LIMIT_COLLECTION,
        key: RATE_LIMIT_KEY,
        userId: userId,
        value: { last_ms: nowMs },
        version: current ? current.version : '*',
        permissionRead: 0,
        permissionWrite: 0,
      },
    ]);
  } catch (e) {
    if (isStorageVersionConflict(e)) {
      throw rpcError(Code.RESOURCE_EXHAUSTED, 'wait before submitting again');
    }
    throw e;
  }
}

// Adds gold to the caller's score for the active season.
// Input: {"gold": integer}. Output: {"score", "rank", "season_id", "ends_at"}.
export function seasonSubmitRpc(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  const userId = requireUserId(ctx);
  const config = getConfig();
  const input = parseObjectPayload(payload);
  allowKeys(input, ['gold']);
  const gold = validateGold(input, config);
  const season = activeSeason(ctx.env, config);

  takeSubmitSlot(nk, userId, Date.now(), config);

  // Returns the post-increment total and a rank computed synchronously by the rank cache
  // (core_leaderboard.go LeaderboardRecordWrite, v3.43.0).
  const record = nk.leaderboardRecordWrite(season.id, userId, ctx.username, gold, 0, undefined, OVERRIDE_INCREMENT);
  return JSON.stringify({
    score: record.score,
    rank: rankOrNull(record.rank),
    season_id: season.id,
    ends_at: record.expiryTime,
  });
}

interface TopEntry {
  rank: number | null;
  user_id: string;
  username: string;
  score: number;
}

// Season overview for the caller. Input: none or {}.
export function seasonInfoRpc(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  const userId = requireUserId(ctx);
  const config = getConfig();
  const input = parseObjectPayload(payload);
  allowKeys(input, []);
  const season = activeSeason(ctx.env, config);

  const boards = nk.leaderboardsGetId([season.id]);
  if (!boards || boards.length === 0) {
    throw rpcError(Code.INTERNAL, 'season leaderboard missing');
  }
  const board = boards[0];
  // Reset times are unix seconds; Nakama omits a key whose value is 0.
  const endsAt = board.nextReset;
  if (typeof endsAt !== 'number' || endsAt <= 0) {
    throw rpcError(Code.INTERNAL, 'season has no end time');
  }
  const startsAt = typeof board.prevReset === 'number' && board.prevReset > 0 ? board.prevReset : null;

  const list = nk.leaderboardRecordsList(season.id, [userId], config.info.top_count);
  const records = (list && list.records) || [];
  const owner = list && list.ownerRecords && list.ownerRecords.length > 0 ? list.ownerRecords[0] : null;

  const top: TopEntry[] = [];
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    top.push({ rank: rankOrNull(r.rank), user_id: r.ownerId, username: r.username, score: r.score });
  }

  return JSON.stringify({
    season_id: season.id,
    starts_at: startsAt,
    ends_at: endsAt,
    server_time: Math.floor(Date.now() / 1000),
    me: owner ? { rank: rankOrNull(owner.rank), score: owner.score } : null,
    top: top,
    pending_rewards: pendingRewards(nk, userId, () => {
      logger.warn('player %s has at least %d unclaimed rewards; season_info lists the newest of the oldest %d until some are claimed', userId, MAX_PENDING_READ, MAX_PENDING_READ);
    }),
  });
}
