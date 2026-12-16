import { requireUserId } from './auth';
import { getConfig } from './config';
import { Code, rpcError } from './errors';
import { allowKeys, parseObjectPayload } from './payload';
import { CLAIMS_COLLECTION, REWARD_ID_PATTERN, REWARDS_COLLECTION } from './rewards';

export const MAX_PENDING_PAGES = 50;
export const PENDING_PAGE_SIZE = 100;
export const MAX_PENDING_SHOWN = 100;
const CLAIM_ATTEMPTS = 2;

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
  const gold = reward.value.gold;
  const currency = typeof reward.value.currency === 'string' ? reward.value.currency : config.rewards.currency;
  if (typeof gold !== 'number' || gold % 1 !== 0 || gold <= 0) {
    logger.error('season reward %s for %s has invalid gold %v', rewardId, userId, gold);
    throw rpcError(Code.INTERNAL, 'reward is invalid');
  }

  const changeset: { [currency: string]: number } = {};
  changeset[currency] = gold;
  let current: nkruntime.StorageObject = reward;
  let result: { walletUpdateAcks: nkruntime.WalletUpdateResult[] } | null = null;
  for (let attempt = 1; result === null; attempt++) {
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
      // A settlement re-run rewrote the reward (new version) between our read and update:
      // retry once with the fresh version.
      const fresh = readOwn(nk, REWARDS_COLLECTION, rewardId, userId);
      if (!fresh || fresh.version === current.version || attempt >= CLAIM_ATTEMPTS) {
        throw e;
      }
      current = fresh;
    }
  }

  const ack = result && result.walletUpdateAcks && result.walletUpdateAcks[0];
  const balance = ack && ack.updated && typeof ack.updated[currency] === 'number' ? ack.updated[currency] : null;
  return JSON.stringify({ reward_id: rewardId, granted: gold, currency: currency, balance: balance });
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
// MAX_PENDING_PAGES) before taking the newest.
export function pendingRewards(nk: nkruntime.Nakama, userId: string): PendingReward[] {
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
