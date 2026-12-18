import { requireUserId } from './auth';
import { getConfig } from './config';
import { Code, rpcError } from './errors';
import { allowKeys, parseObjectPayload } from './payload';
import { KitConfig } from './config';
import { kitLeaderboardIds, settleSeason } from './settle';
import { CLAIMS_COLLECTION, Payout, payoutFor, RESULTS_COLLECTION, RETRY_COLLECTION, REWARD_ID_PATTERN, REWARDS_COLLECTION, SYSTEM_USER_ID } from './rewards';

export const MAX_PENDING_PAGES = 50;
export const PENDING_PAGE_SIZE = 100;
export const MAX_PENDING_SHOWN = 100;
// The most rewards pendingRewards reads for one player.
export const MAX_PENDING_READ = MAX_PENDING_PAGES * PENDING_PAGE_SIZE;
// Attempts to pay a reward that settlement re-runs keep rewriting; then the player is asked to retry.
const CLAIM_ATTEMPTS = 3;
// A claim retries a season's settlement only once the normal run has had this long (seconds
// after the period ended), and at most once per RETRY_INTERVAL_SEC per season across all players.
export const RETRY_GRACE_SEC = 300;
export const RETRY_INTERVAL_SEC = 60;

// The largest reward the current config can pay; used only for seasons settled before 0.1.2,
// whose snapshots have no payout table.
function maxReward(config: KitConfig): number {
  let max = config.rewards.participation_gold;
  for (let i = 0; i < config.rewards.tiers.length; i++) {
    max = Math.max(max, config.rewards.tiers[i].gold);
  }
  return max;
}

// Checks a stored reward against what the server itself recorded, so a reward object a client
// managed to create (possible before 0.1.2 added storage hooks) can't be claimed: the season
// must be settled, the player must have that score in it, and the amount and currency must be
// what the season's payout table gives for that score. Returns a reason, or null if valid.
function forgeryReason(
  nk: nkruntime.Nakama,
  config: KitConfig,
  rewardId: string,
  userId: string,
  reward: nkruntime.StorageObject,
  results: nkruntime.StorageObject,
): string | null {
  const sep = rewardId.lastIndexOf(':');
  const leaderboardId = rewardId.slice(0, sep);
  const expiry = Number(rewardId.slice(sep + 1));
  const v = reward.value;
  const snapshot = results.value;
  const currency = typeof snapshot.currency === 'string' ? snapshot.currency : config.rewards.currency;
  if (v.currency !== undefined && v.currency !== currency) {
    return 'currency ' + v.currency + ' is not the season currency ' + currency;
  }
  let record: nkruntime.LeaderboardRecord | null = null;
  try {
    const list = nk.leaderboardRecordsList(leaderboardId, [userId], 1, undefined, expiry);
    const owners = (list && list.ownerRecords) || [];
    for (let i = 0; i < owners.length; i++) {
      if (owners[i].ownerId === userId) {
        record = owners[i];
      }
    }
  } catch (_e) {
    return 'no such season';
  }
  if (record === null) {
    return 'player has no score in that season';
  }
  if (record.score !== v.score) {
    return 'score ' + v.score + ' is not the recorded ' + record.score;
  }
  if (Array.isArray(snapshot.payouts)) {
    const expected = payoutFor(snapshot.payouts as Payout[], record.score);
    return v.gold === expected ? null : 'gold ' + v.gold + ' is not the ' + expected + ' that score earned';
  }
  return v.gold <= maxReward(config) ? null : 'gold ' + v.gold + ' is more than any reward';
}

// Settles the reward's period if it is an ended period of a kit leaderboard, the normal run has
// had RETRY_GRACE_SEC, and no claim has tried in the last RETRY_INTERVAL_SEC (a create-or-update
// marker decides which of several concurrent claims runs it). Never throws.
function retrySettlement(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, config: KitConfig, rewardId: string): void {
  const sep = rewardId.lastIndexOf(':');
  const leaderboardId = rewardId.slice(0, sep);
  const expiry = Number(rewardId.slice(sep + 1));
  try {
    if (kitLeaderboardIds(config, ctx.env).indexOf(leaderboardId) < 0) {
      return;
    }
    const boards = nk.leaderboardsGetId([leaderboardId]);
    const board = boards && boards.length > 0 ? boards[0] : null;
    if (!board || typeof board.prevReset !== 'number' || expiry > board.prevReset || expiry <= board.createTime) {
      return;
    }
    const now = Math.floor(Date.now() / 1000);
    if (now - expiry < RETRY_GRACE_SEC) {
      return;
    }
    const marker = readOwn(nk, RETRY_COLLECTION, rewardId, SYSTEM_USER_ID);
    if (marker && typeof marker.value.at === 'number' && now - marker.value.at < RETRY_INTERVAL_SEC) {
      return;
    }
    try {
      nk.storageWrite([
        { collection: RETRY_COLLECTION, key: rewardId, userId: SYSTEM_USER_ID, value: { at: now }, version: marker ? marker.version : '*', permissionRead: 0, permissionWrite: 0 },
      ]);
    } catch (_e) {
      return; // another claim is retrying it
    }
    const result = settleSeason(nk, logger, config, leaderboardId, expiry, 'claim');
    logger.warn('season %s settled by a claim: %s', rewardId, result.status);
  } catch (e) {
    logger.error('season %s settlement retry from a claim failed: %s', rewardId, e instanceof Error ? e.message : String(e));
  }
}

function readOwn(nk: nkruntime.Nakama, collection: string, key: string, userId: string): nkruntime.StorageObject | null {
  const found = nk.storageRead([{ collection: collection, key: key, userId: userId }]);
  return found && found.length > 0 ? found[0] : null;
}

// Pays one season reward into the caller's wallet, exactly once.
// Input: {"reward_id": "<leaderboard_id>:<expiry>"}.
// Output: {"reward_id", "granted", "currency", "balance"}.
export function seasonClaimRpc(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  const userId = requireUserId(ctx);
  const config = getConfig();
  const input = parseObjectPayload(payload);
  allowKeys(input, ['reward_id']);
  const rewardId = input.reward_id;
  if (typeof rewardId !== 'string' || !REWARD_ID_PATTERN.test(rewardId)) {
    throw rpcError(Code.INVALID_ARGUMENT, 'reward_id must look like <season_id>:<end_time>');
  }

  // Reads the caller's own object, so another player's reward id is simply not found.
  const reward = readOwn(nk, REWARDS_COLLECTION, rewardId, userId);
  if (!reward) {
    if (readOwn(nk, CLAIMS_COLLECTION, rewardId, userId)) {
      throw rpcError(Code.ALREADY_EXISTS, 'reward already claimed');
    }
    throw rpcError(Code.NOT_FOUND, 'reward not found');
  }
  // Settlement writes rewards first and the results snapshot last.
  let results = readOwn(nk, RESULTS_COLLECTION, rewardId, SYSTEM_USER_ID);
  if (!results) {
    // A reward without a snapshot: settlement is running, or failed part-way. Finish it here
    // (re-runs are safe), so players don't wait for the next reset or a restart.
    retrySettlement(ctx, logger, nk, config, rewardId);
    results = readOwn(nk, RESULTS_COLLECTION, rewardId, SYSTEM_USER_ID);
    if (!results) {
      throw rpcError(Code.UNAVAILABLE, 'season is still being settled, try again shortly');
    }
  }

  // Each attempt checks and pays the exact reward version it deletes, so a reward a
  // settlement re-run rewrote is checked again rather than paid at the amount first read.
  let current: nkruntime.StorageObject = reward;
  for (let attempt = 1; ; attempt++) {
    const gold = current.value.gold;
    const currency = typeof current.value.currency === 'string' ? current.value.currency : config.rewards.currency;
    if (typeof gold !== 'number' || gold % 1 !== 0 || gold <= 0) {
      logger.error('season reward %s for %s has invalid gold %v', rewardId, userId, gold);
      throw rpcError(Code.INTERNAL, 'reward is invalid');
    }
    const forged = forgeryReason(nk, config, rewardId, userId, current, results);
    if (forged !== null) {
      logger.warn('refused season reward %s for %s: %s', rewardId, userId, forged);
      throw rpcError(Code.INTERNAL, 'reward is invalid');
    }
    const changeset: { [currency: string]: number } = {};
    changeset[currency] = gold;
    let result: { walletUpdateAcks: nkruntime.WalletUpdateResult[] };
    try {
      // One database transaction (core_multi.go, Nakama v3.43.0): the claim record is created
      // (fails if it exists), the reward is deleted (fails if it changed), and the wallet is
      // paid, or none of it happens.
      result = nk.multiUpdate(
        null,
        [
          {
            collection: CLAIMS_COLLECTION,
            key: rewardId,
            userId: userId,
            value: { claimed_at: Math.floor(Date.now() / 1000), gold: gold, currency: currency },
            version: '*',
            permissionRead: 1,
            permissionWrite: 0,
          },
        ],
        [{ collection: REWARDS_COLLECTION, key: rewardId, userId: userId, version: current.version }],
        [{ userId: userId, changeset: changeset, metadata: { reason: 'season_reward', reward_id: rewardId } }],
        true,
      );
    } catch (e) {
      // Decide by state, not by the error text.
      if (readOwn(nk, CLAIMS_COLLECTION, rewardId, userId)) {
        // A concurrent claim won. A settlement re-run may also have recreated the reward
        // after it was claimed; remove that leftover so it stops showing as pending.
        try {
          nk.storageDelete([{ collection: REWARDS_COLLECTION, key: rewardId, userId: userId }]);
        } catch (_ignored) {
          // Best effort: the claim record already prevents a second payout.
        }
        throw rpcError(Code.ALREADY_EXISTS, 'reward already claimed');
      }
      const fresh = readOwn(nk, REWARDS_COLLECTION, rewardId, userId);
      if (!fresh) {
        throw rpcError(Code.NOT_FOUND, 'reward not found');
      }
      if (fresh.version === current.version) {
        throw e; // not a rewrite: a real failure
      }
      // A settlement re-run rewrote the reward between our read and update.
      if (attempt >= CLAIM_ATTEMPTS) {
        logger.warn('season reward %s for %s kept changing during the claim; asked the player to retry', rewardId, userId);
        throw rpcError(Code.UNAVAILABLE, 'season is still being settled, try again shortly');
      }
      current = fresh;
      // A re-run rewrites the snapshot last; use the newest one if it's there.
      results = readOwn(nk, RESULTS_COLLECTION, rewardId, SYSTEM_USER_ID) || results;
      continue;
    }
    const ack = result && result.walletUpdateAcks && result.walletUpdateAcks[0];
    const balance = ack && ack.updated && typeof ack.updated[currency] === 'number' ? ack.updated[currency] : null;
    return JSON.stringify({ reward_id: rewardId, granted: gold, currency: currency, balance: balance });
  }
}

export interface PendingReward {
  reward_id: string;
  season_id: string;
  ends_at: number;
  rank: number;
  score: number;
  gold: number;
  currency: string;
}

// The caller's unclaimed rewards, newest first, at most MAX_PENDING_SHOWN. Claims delete the
// reward object; rewards that still have a claim record (left over from a settlement re-run)
// are filtered out. storageList returns keys oldest first, so all pages are read (up to
// MAX_PENDING_PAGES) before taking the newest. A player with more than MAX_PENDING_READ
// rewards sees the newest of the oldest MAX_PENDING_READ; nothing is lost, and claiming
// those brings the rest into view. onTruncated is called when that happens.
export function pendingRewards(nk: nkruntime.Nakama, userId: string, onTruncated?: () => void): PendingReward[] {
  const all: PendingReward[] = [];
  let cursor: string | undefined = undefined;
  for (let page = 0; page < MAX_PENDING_PAGES; page++) {
    const list: nkruntime.StorageObjectList = nk.storageList(userId, REWARDS_COLLECTION, PENDING_PAGE_SIZE, cursor);
    const objects = (list && list.objects) || [];
    for (let i = 0; i < objects.length; i++) {
      const v = objects[i].value;
      all.push({
        reward_id: objects[i].key,
        season_id: v.leaderboard_id,
        ends_at: v.expiry,
        rank: v.rank,
        score: v.score,
        gold: v.gold,
        currency: v.currency,
      });
    }
    cursor = list && list.cursor ? list.cursor : undefined;
    if (!cursor) {
      break;
    }
  }
  if (cursor && onTruncated) {
    onTruncated();
  }
  all.sort((a, b) => b.ends_at - a.ends_at);
  const newest = all.slice(0, MAX_PENDING_SHOWN);
  if (newest.length === 0) {
    return newest;
  }
  const claims = nk.storageRead(newest.map((r) => ({ collection: CLAIMS_COLLECTION, key: r.reward_id, userId: userId })));
  const claimed: { [key: string]: boolean } = {};
  for (let i = 0; claims && i < claims.length; i++) {
    claimed[claims[i].key] = true;
  }
  return newest.filter((r) => !claimed[r.reward_id]);
}
