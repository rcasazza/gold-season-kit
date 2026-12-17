import { getConfig, KitConfig } from './config';
import { isDevMode } from './env';
import { Code, rpcError } from './errors';
import { isStorageVersionConflict } from './nakama';
import { allowKeys, parseObjectPayload } from './payload';
import {
  CLAIMS_COLLECTION,
  competitionRanks,
  RESULTS_COLLECTION,
  rewardFor,
  rewardKey,
  payoutTable,
  REWARDS_COLLECTION,
  SNAPSHOT_SIZE,
  SYSTEM_USER_ID,
} from './rewards';

export type SettleSource = 'hook' | 'startup' | 'rpc' | 'claim';
export type SettleStatus = 'settled' | 'already_settled' | 'empty' | 'skipped';

export interface SettleResult {
  leaderboard_id: string;
  expiry: number | null;
  status: SettleStatus;
  source: SettleSource | null;
}

export const PAGE_SIZE = 1000;
export const BATCH_SIZE = 100;
// How many periods before the latest the startup check and reset hook look at, to settle a
// season whose settlement failed (for example a database error while writing rewards).
export const CATCH_UP_PERIODS = 4;

interface PeriodRecord {
  ownerId: string;
  username: string;
  score: number;
}

interface RewardEntry {
  userId: string;
  username: string;
  rank: number;
  score: number;
  gold: number;
}

// The leaderboards whose periods the kit settles: the weekly one, plus the test one in dev mode.
export function kitLeaderboardIds(config: KitConfig, env: { [key: string]: string } | null | undefined): string[] {
  const ids = [config.season.leaderboard_id];
  if (isDevMode(env)) {
    ids.push(config.season.test_leaderboard_id);
  }
  return ids;
}

function errorMessage(e: unknown): string {
  return e && typeof (e as { message?: unknown }).message === 'string' ? (e as { message: string }).message : String(e);
}

// All records of the period that ended at `expiry`, highest score first. overrideExpiry
// matches expiry_time exactly, and the cursor only works with the same overrideExpiry
// (core_leaderboard.go, Nakama v3.43.0). A limit of 0 would return nothing.
export function listPeriod(nk: nkruntime.Nakama, leaderboardId: string, expiry: number): PeriodRecord[] {
  const out: PeriodRecord[] = [];
  let cursor: string | undefined = undefined;
  do {
    const page: nkruntime.LeaderboardRecordList = nk.leaderboardRecordsList(leaderboardId, undefined, PAGE_SIZE, cursor, expiry);
    const records = (page && page.records) || [];
    for (let i = 0; i < records.length; i++) {
      out.push({ ownerId: records[i].ownerId, username: records[i].username, score: records[i].score });
    }
    cursor = page && page.nextCursor ? page.nextCursor : undefined;
  } while (cursor);
  return out;
}

function readResults(nk: nkruntime.Nakama, key: string): nkruntime.StorageObject | null {
  const found = nk.storageRead([{ collection: RESULTS_COLLECTION, key: key, userId: SYSTEM_USER_ID }]);
  return found && found.length > 0 ? found[0] : null;
}

// Writes reward entries. If a batch fails, retries one at a time: an entry whose account was
// deleted after the season (its write breaks the foreign key and fails the whole batch) is
// skipped; any other failure throws, so no snapshot is written and the season stays
// unsettled for the next run (startup check or season_settle) instead of losing rewards.
function writeRewards(nk: nkruntime.Nakama, writes: nkruntime.StorageWriteRequest[], logger: nkruntime.Logger, label: string): void {
  if (writes.length === 0) {
    return;
  }
  try {
    nk.storageWrite(writes);
    return;
  } catch (e) {
    logger.warn('%s: batch of %d failed (%s); retrying one at a time', label, writes.length, errorMessage(e));
  }
  for (let i = 0; i < writes.length; i++) {
    try {
      nk.storageWrite([writes[i]]);
    } catch (e) {
      const users = nk.usersGetId([writes[i].userId || '']);
      if (users && users.length > 0) {
        throw e; // the account exists, so this isn't a deleted player: stop and retry later
      }
      logger.warn('%s: skipped deleted account %s', label, writes[i].userId);
    }
  }
}

// Sends notifications in one call; if that fails, one at a time, skipping any that still
// fail (a lost notification loses no reward: it stays in pending_rewards).
function writeWithFallback<T>(items: T[], write: (batch: T[]) => void, logger: nkruntime.Logger, label: string): void {
  try {
    write(items);
    return;
  } catch (e) {
    logger.warn('%s: batch of %d failed (%s); retrying one at a time', label, items.length, errorMessage(e));
  }
  for (let i = 0; i < items.length; i++) {
    try {
      write([items[i]]);
    } catch (e) {
      logger.error('%s: skipped one item: %s', label, errorMessage(e));
    }
  }
}

// Settles the season period of `leaderboardId` that ended at `expiry`: writes a reward entry
// per rewarded player, then a create-only results snapshot (the "settled" marker), then sends
// notifications. Safe to run any number of times and concurrently: only the run that creates
// the snapshot sends notifications, and re-runs skip players who already claimed.
export function settleSeason(
  nk: nkruntime.Nakama,
  logger: nkruntime.Logger,
  config: KitConfig,
  leaderboardId: string,
  expiry: number,
  source: SettleSource,
): SettleResult {
  const key = rewardKey(leaderboardId, expiry);
  const existing = readResults(nk, key);
  if (existing) {
    return { leaderboard_id: leaderboardId, expiry: expiry, status: 'already_settled', source: existing.value.source || null };
  }

  const records = listPeriod(nk, leaderboardId, expiry);
  if (records.length === 0) {
    return { leaderboard_id: leaderboardId, expiry: expiry, status: 'empty', source: null };
  }

  const ranks = competitionRanks(records.map((r) => r.score));
  const rewards: RewardEntry[] = [];
  for (let i = 0; i < records.length; i++) {
    const gold = rewardFor(ranks[i], records[i].score, config);
    if (gold > 0) {
      rewards.push({ userId: records[i].ownerId, username: records[i].username, rank: ranks[i], score: records[i].score, gold: gold });
    }
  }

  const currency = config.rewards.currency;
  // Players who already claimed (possible only on a re-run) get no new entry and no notification.
  const notify: RewardEntry[] = [];
  for (let start = 0; start < rewards.length; start += BATCH_SIZE) {
    const batch = rewards.slice(start, start + BATCH_SIZE);
    // A re-run must not recreate a reward that was already claimed (claims delete it).
    const claims = nk.storageRead(batch.map((r) => ({ collection: CLAIMS_COLLECTION, key: key, userId: r.userId })));
    const claimed: { [userId: string]: boolean } = {};
    for (let i = 0; claims && i < claims.length; i++) {
      claimed[claims[i].userId] = true;
    }
    const writes: nkruntime.StorageWriteRequest[] = [];
    for (let i = 0; i < batch.length; i++) {
      const r = batch[i];
      if (claimed[r.userId]) {
        continue;
      }
      notify.push(r);
      writes.push({
        collection: REWARDS_COLLECTION,
        key: key,
        userId: r.userId,
        // No version: a re-run rewrites identical values.
        value: { leaderboard_id: leaderboardId, expiry: expiry, rank: r.rank, score: r.score, gold: r.gold, currency: currency },
        permissionRead: 1,
        permissionWrite: 0,
      });
    }
    writeRewards(nk, writes, logger, 'season ' + key + ' rewards');
  }

  const top = [];
  for (let i = 0; i < records.length && i < SNAPSHOT_SIZE; i++) {
    top.push({ rank: ranks[i], user_id: records[i].ownerId, username: records[i].username, score: records[i].score });
  }
  try {
    nk.storageWrite([
      {
        collection: RESULTS_COLLECTION,
        key: key,
        userId: SYSTEM_USER_ID,
        value: {
          leaderboard_id: leaderboardId,
          expiry: expiry,
          settled_at: Math.floor(Date.now() / 1000),
          source: source,
          participants: records.length,
          rewarded: rewards.length,
          top: top,
          // What each score earned; season_claim checks rewards against it.
          currency: currency,
          payouts: payoutTable(rewards),
        },
        version: '*',
        permissionRead: 0,
        permissionWrite: 0,
      },
    ]);
  } catch (e) {
    if (isStorageVersionConflict(e)) {
      const winner = readResults(nk, key);
      return { leaderboard_id: leaderboardId, expiry: expiry, status: 'already_settled', source: winner ? winner.value.source || null : null };
    }
    throw e;
  }

  const notifications: nkruntime.NotificationRequest[] = notify.map((r) => ({
    userId: r.userId,
    subject: 'Season ended',
    content: { reward_id: key, season_id: leaderboardId, expiry: expiry, rank: r.rank, score: r.score, gold: r.gold, currency: currency },
    code: config.rewards.notification_code,
    persistent: true,
    // senderId is omitted: Nakama v3.43.0 rejects null ("expects 'senderId' value to be a
    // string") although the typings allow it. Omitted means the system user.
  }));
  for (let start = 0; start < notifications.length; start += BATCH_SIZE) {
    writeWithFallback(notifications.slice(start, start + BATCH_SIZE), (items) => nk.notificationsSend(items), logger, 'season ' + key + ' notifications');
  }

  logger.info('season %s settled by %s: %d participants, %d rewarded', key, source, records.length, rewards.length);
  return { leaderboard_id: leaderboardId, expiry: expiry, status: 'settled', source: source };
}

// Settles the most recent ended period of a leaderboard, if it ended after the board existed.
export function settleLatest(nk: nkruntime.Nakama, logger: nkruntime.Logger, config: KitConfig, leaderboardId: string, source: SettleSource): SettleResult {
  const boards = nk.leaderboardsGetId([leaderboardId]);
  if (!boards || boards.length === 0) {
    throw new Error('leaderboard ' + leaderboardId + ' not found');
  }
  const board = boards[0];
  // At startup prevReset is the last ended period's expiry; Nakama omits it when 0.
  const prev = board.prevReset;
  if (typeof prev !== 'number' || prev <= 0 || prev <= board.createTime) {
    return { leaderboard_id: leaderboardId, expiry: null, status: 'skipped', source: null };
  }
  return settleSeason(nk, logger, config, leaderboardId, prev, source);
}

function cronFor(config: KitConfig, leaderboardId: string): string {
  return leaderboardId === config.season.test_leaderboard_id ? config.season.test_reset_cron : config.season.reset_cron;
}

// Settles any of the CATCH_UP_PERIODS periods before `after` that are still unsettled. A
// settled period costs one storage read; an empty one (never given a snapshot) one leaderboard
// read. Never throws; failures are logged.
export function settleEarlier(nk: nkruntime.Nakama, logger: nkruntime.Logger, config: KitConfig, leaderboardId: string, after: number, source: SettleSource): void {
  let createTime: number;
  try {
    const boards = nk.leaderboardsGetId([leaderboardId]);
    if (!boards || boards.length === 0) {
      return;
    }
    createTime = boards[0].createTime;
  } catch (e) {
    logger.error('season %s catch-up skipped: %s', leaderboardId, errorMessage(e));
    return;
  }
  const cron = cronFor(config, leaderboardId);
  let expiry = after;
  for (let i = 0; i < CATCH_UP_PERIODS; i++) {
    let previous: number;
    try {
      previous = nk.cronPrev(cron, expiry - 1);
    } catch (e) {
      logger.error('season %s catch-up skipped: %s', leaderboardId, errorMessage(e));
      return;
    }
    if (!(previous < expiry)) {
      return; // never loop on an unexpected answer
    }
    expiry = previous;
    if (!(expiry > createTime)) {
      return;
    }
    try {
      const result = settleSeason(nk, logger, config, leaderboardId, expiry, source);
      if (result.status === 'settled') {
        logger.warn('season %s:%d settled late by the %s catch-up', leaderboardId, expiry, source);
      }
    } catch (e) {
      logger.error('season %s:%d still unsettled: %s (run season_settle with {"leaderboard_id":"%s","expiry":%d})', leaderboardId, expiry, errorMessage(e), leaderboardId, expiry);
    }
  }
}

// The leaderboard's last ended period, or null if there is none or it can't be read.
function latestEnded(nk: nkruntime.Nakama, leaderboardId: string): number | null {
  try {
    const boards = nk.leaderboardsGetId([leaderboardId]);
    if (!boards || boards.length === 0) {
      return null;
    }
    const prev = boards[0].prevReset;
    return typeof prev === 'number' && prev > boards[0].createTime ? prev : null;
  } catch (_e) {
    return null;
  }
}

// Called from InitModule: Nakama's scheduler only schedules future resets, so a reset that
// passed while the server was down never fires the hook (leaderboard_scheduler.go, v3.43.0).
// Never throws: a settlement problem must not stop the server.
export function settleOnStartup(nk: nkruntime.Nakama, logger: nkruntime.Logger, env: { [key: string]: string } | null | undefined): void {
  const config = getConfig();
  const ids = kitLeaderboardIds(config, env);
  for (let i = 0; i < ids.length; i++) {
    let latest: number | null = null;
    try {
      const result = settleLatest(nk, logger, config, ids[i], 'startup');
      logger.info('startup season check %s: %s', ids[i], result.status);
      latest = result.expiry;
    } catch (e) {
      logger.error('startup season check %s failed: %s (run season_settle to retry)', ids[i], errorMessage(e));
      latest = latestEnded(nk, ids[i]);
    }
    if (latest !== null) {
      settleEarlier(nk, logger, config, ids[i], latest, 'startup');
    }
  }
}

// Leaderboard reset hook. `reset` is the ended period's expiry (leaderboard.prevReset here is
// the ended period's start, so it is not used). A throwing hook is not retried, so errors are
// logged and left to the startup check or season_settle.
export function onLeaderboardReset(
  ctx: nkruntime.Context,
  logger: nkruntime.Logger,
  nk: nkruntime.Nakama,
  leaderboard: nkruntime.Leaderboard,
  reset: number,
): void {
  const config = getConfig();
  if (kitLeaderboardIds(config, ctx.env).indexOf(leaderboard.id) < 0) {
    return;
  }
  try {
    const result = settleSeason(nk, logger, config, leaderboard.id, reset, 'hook');
    if (result.status !== 'settled') {
      logger.debug('season %s:%d reset hook: %s', leaderboard.id, reset, result.status);
    }
  } catch (e) {
    logger.error('season %s:%d settlement failed in reset hook: %s (retried at the next reset, startup or claim; or run season_settle with {"leaderboard_id":"%s","expiry":%d})', leaderboard.id, reset, errorMessage(e), leaderboard.id, reset);
  }
  settleEarlier(nk, logger, config, leaderboard.id, reset, 'hook');
}

// Server-only catch-up. Input {} settles the latest ended period of each kit leaderboard;
// {"leaderboard_id", "expiry"} settles one specific ended period.
export function seasonSettleRpc(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  if (ctx.userId) {
    throw rpcError(Code.PERMISSION_DENIED, 'season_settle is server-only');
  }
  const config = getConfig();
  const input = parseObjectPayload(payload);
  allowKeys(input, ['leaderboard_id', 'expiry']);
  const ids = kitLeaderboardIds(config, ctx.env);

  if (input.leaderboard_id === undefined && input.expiry === undefined) {
    const results: SettleResult[] = [];
    for (let i = 0; i < ids.length; i++) {
      results.push(settleLatest(nk, logger, config, ids[i], 'rpc'));
    }
    return JSON.stringify({ results: results });
  }

  const id = input.leaderboard_id;
  if (typeof id !== 'string' || ids.indexOf(id) < 0) {
    throw rpcError(Code.INVALID_ARGUMENT, 'leaderboard_id must be one of: ' + ids.join(', '));
  }
  const boards = nk.leaderboardsGetId([id]);
  const board = boards && boards.length > 0 ? boards[0] : null;
  const expiry = input.expiry;
  const latest = board && typeof board.prevReset === 'number' ? board.prevReset : 0;
  if (!board || typeof expiry !== 'number' || expiry % 1 !== 0 || expiry <= board.createTime || expiry > latest) {
    throw rpcError(Code.INVALID_ARGUMENT, 'expiry must be the end time of a finished period of ' + id);
  }
  return JSON.stringify({ results: [settleSeason(nk, logger, config, id, expiry, 'rpc')] });
}
