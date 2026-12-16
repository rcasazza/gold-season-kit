import { pendingRewards, seasonClaimRpc } from '../src/claim';
import { getConfig } from '../src/config';
import { Code } from '../src/errors';
import { ensureLeaderboards } from '../src/leaderboard';
import { CLAIMS_COLLECTION, REWARDS_COLLECTION } from '../src/rewards';
import { seasonInfoRpc } from '../src/season';
import { settleSeason } from '../src/settle';
import { FakeNakama } from './fakeNakama';
import { expectRpcError, makeCtx, makeLogger } from './helpers';

const config = getConfig();
const W = 'gold_season_v1';

function settled(scores: Record<string, number>) {
  const nk = new FakeNakama();
  ensureLeaderboards(nk.asNk(), makeLogger(), config, {});
  for (const [u, s] of Object.entries(scores)) nk.leaderboardRecordWrite(W, u, 'name-' + u, s, 0, undefined, 'increment');
  const ended = nk.endPeriod();
  settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'hook');
  return { nk, key: W + ':' + ended, ended };
}

const player = (id: string) => makeCtx({ userId: id, username: 'name-' + id });
const claim = (nk: FakeNakama, user: string, rewardId: unknown) =>
  JSON.parse(seasonClaimRpc(player(user), makeLogger(), nk.asNk(), JSON.stringify({ reward_id: rewardId })));

describe('seasonClaimRpc (T7)', () => {
  it('pays the reward into the wallet, records the claim, removes the reward, and logs to the ledger', () => {
    const { nk, key } = settled({ a: 10, b: 5 });
    expect(claim(nk, 'a', key)).toEqual({ reward_id: key, granted: 500, currency: 'gold', balance: 500 });
    expect(nk.wallets.get('a')).toEqual({ gold: 500 });
    expect(nk.ledger).toEqual([{ userId: 'a', changeset: { gold: 500 }, metadata: { reason: 'season_reward', reward_id: key } }]);
    expect(nk.storage.get(nk.sk(CLAIMS_COLLECTION, key, 'a'))).toEqual(expect.objectContaining({ value: { claimed_at: expect.any(Number), gold: 500, currency: 'gold' }, permissionRead: 1, permissionWrite: 0 }));
    expect(nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))).toBeUndefined();
  });

  it('adds to an existing balance', () => {
    const { nk, key } = settled({ a: 10 });
    nk.wallets.set('a', { gold: 42, gems: 3 });
    expect(claim(nk, 'a', key).balance).toBe(542);
    expect(nk.wallets.get('a')).toEqual({ gold: 542, gems: 3 });
  });

  it('rejects a second claim with already exists and no wallet change', () => {
    const { nk, key } = settled({ a: 10 });
    claim(nk, 'a', key);
    expectRpcError(() => claim(nk, 'a', key), Code.ALREADY_EXISTS, 'reward already claimed');
    expect(nk.wallets.get('a')).toEqual({ gold: 500 });
    expect(nk.ledger).toHaveLength(1);
  });

  it("rejects another player's reward id as not found", () => {
    const { nk, key } = settled({ a: 10, b: 5 });
    expectRpcError(() => claim(nk, 'c', key), Code.NOT_FOUND, 'reward not found');
    expect(nk.wallets.get('c')).toBeUndefined();
    expect(claim(nk, 'b', key).granted).toBe(300);
    expect(nk.wallets.get('a')).toBeUndefined();
  });

  it('rejects a well-formed id that never existed', () => {
    const { nk } = settled({ a: 10 });
    expectRpcError(() => claim(nk, 'a', W + ':1'), Code.NOT_FOUND, 'reward not found');
  });

  it('a concurrent claim that loses the race is already exists, and the wallet is paid once', () => {
    const { nk, key } = settled({ a: 10 });
    const realRead = nk.storageRead.bind(nk);
    let first = true;
    nk.storageRead = (reqs) => {
      const out = realRead(reqs);
      if (first && reqs[0].collection === REWARDS_COLLECTION) {
        first = false;
        claim(nk, 'a', key); // the other request completes between our read and our update
      }
      return out;
    };
    expectRpcError(() => claim(nk, 'a', key), Code.ALREADY_EXISTS, 'reward already claimed');
    expect(nk.wallets.get('a')).toEqual({ gold: 500 });
  });

  it('rethrows an update failure when no claim exists, leaving nothing changed', () => {
    const { nk, key } = settled({ a: 10 });
    nk.multiUpdateError = new Error('db down');
    expect(() => claim(nk, 'a', key)).toThrow('db down');
    expect(nk.wallets.get('a')).toBeUndefined();
    expect(nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))).toBeDefined();
  });

  it('retries once when a settlement re-run rewrote the reward between read and update', () => {
    const { nk, key } = settled({ a: 10 });
    const realRead = nk.storageRead.bind(nk);
    let bumped = false;
    nk.storageRead = (reqs) => {
      const out = realRead(reqs);
      if (!bumped && reqs[0].collection === REWARDS_COLLECTION) {
        bumped = true;
        nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))!.version = 'rewritten';
      }
      return out;
    };
    expect(claim(nk, 'a', key)).toEqual(expect.objectContaining({ granted: 500, balance: 500 }));
    expect(nk.calls.filter((c) => c === 'multiUpdate')).toHaveLength(2);
    expect(nk.wallets.get('a')).toEqual({ gold: 500 });
  });

  it('gives up after the retry and leaves nothing changed when the reward keeps changing', () => {
    const { nk, key } = settled({ a: 10 });
    const realRead = nk.storageRead.bind(nk);
    let n = 0;
    nk.storageRead = (reqs) => {
      const out = realRead(reqs);
      if (reqs[0].collection === REWARDS_COLLECTION) nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))!.version = 'v-' + n++;
      return out;
    };
    expect(() => claim(nk, 'a', key)).toThrow(/Storage delete rejected/);
    expect(nk.calls.filter((c) => c === 'multiUpdate')).toHaveLength(2);
    expect(nk.storage.get(nk.sk(CLAIMS_COLLECTION, key, 'a'))).toBeUndefined();
    expect(nk.wallets.get('a')).toBeUndefined();
  });

  it('rethrows when the reward vanished and no claim exists', () => {
    const { nk, key } = settled({ a: 10 });
    const realUpdate = nk.multiUpdate.bind(nk);
    nk.multiUpdate = (...args: Parameters<FakeNakama['multiUpdate']>) => {
      nk.storage.delete(nk.sk(REWARDS_COLLECTION, key, 'a'));
      return realUpdate(...args);
    };
    expect(() => claim(nk, 'a', key)).toThrow(/Storage delete rejected/);
    expect(nk.calls.filter((c) => c === 'multiUpdate')).toHaveLength(1);
  });

  it('removes a leftover reward that a settlement re-run recreated after the claim', () => {
    const { nk, key } = settled({ a: 10 });
    claim(nk, 'a', key);
    // A concurrent settlement run recreates the reward after the claim.
    nk.storageWrite([{ collection: REWARDS_COLLECTION, key, userId: 'a', value: { leaderboard_id: W, expiry: 1, rank: 1, score: 10, gold: 500, currency: 'gold' } }]);
    expect(pendingRewards(nk.asNk(), 'a')).toEqual([]); // filtered by the claim
    expectRpcError(() => claim(nk, 'a', key), Code.ALREADY_EXISTS, 'reward already claimed');
    expect(nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))).toBeUndefined();
    expect(nk.wallets.get('a')).toEqual({ gold: 500 });
  });

  it('still answers already claimed when removing the leftover fails', () => {
    const { nk, key } = settled({ a: 10 });
    claim(nk, 'a', key);
    nk.storageWrite([{ collection: REWARDS_COLLECTION, key, userId: 'a', value: { gold: 500 } }]);
    nk.storageDeleteError = new Error('db down');
    expectRpcError(() => claim(nk, 'a', key), Code.ALREADY_EXISTS, 'reward already claimed');
  });

  it.each([
    ['missing', undefined],
    ['a number', 5],
    ['empty', ''],
    ['no colon', W],
    ['uppercase', 'Gold_season_v1:1'],
    ['letters in expiry', W + ':12a'],
    ['13-digit expiry', W + ':' + '1'.repeat(13)],
    ['extra part', W + ':1:2'],
  ])('rejects a reward id that is %s', (_l, id) => {
    const { nk } = settled({ a: 10 });
    expectRpcError(() => claim(nk, 'a', id), Code.INVALID_ARGUMENT, 'reward_id must look like <season_id>:<end_time>');
  });

  it('rejects unknown fields', () => {
    const { nk, key } = settled({ a: 10 });
    expectRpcError(() => seasonClaimRpc(player('a'), makeLogger(), nk.asNk(), JSON.stringify({ reward_id: key, gold: 9999 })), Code.INVALID_ARGUMENT, 'unknown field: gold');
  });

  it('rejects server calls', () => {
    const { nk, key } = settled({ a: 10 });
    const ctx = makeCtx();
    delete (ctx as { userId?: string }).userId;
    expectRpcError(() => seasonClaimRpc(ctx, makeLogger(), nk.asNk(), JSON.stringify({ reward_id: key })), Code.PERMISSION_DENIED);
  });

  it.each([['zero', 0], ['negative', -5], ['a fraction', 2.5], ['a string', '500'], ['missing', undefined]])(
    'refuses a stored reward whose gold is %s, without paying',
    (_l, gold) => {
      const { nk, key } = settled({ a: 10 });
      const obj = nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))!;
      obj.value = { ...obj.value, gold };
      const logger = makeLogger();
      expectRpcError(() => seasonClaimRpc(player('a'), logger, nk.asNk(), JSON.stringify({ reward_id: key })), Code.INTERNAL, 'reward is invalid');
      expect(nk.wallets.get('a')).toBeUndefined();
      expect(logger.lines[0]).toMatch(/has invalid gold/);
    },
  );

  it('pays in the currency stored with the reward', () => {
    const { nk, key } = settled({ a: 10 });
    const obj = nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))!;
    obj.value = { ...obj.value, currency: 'gems' };
    expect(claim(nk, 'a', key)).toEqual(expect.objectContaining({ currency: 'gems', balance: 500 }));
  });

  it('falls back to the configured currency when the reward has none', () => {
    const { nk, key } = settled({ a: 10 });
    const obj = nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))!;
    delete obj.value.currency;
    expect(claim(nk, 'a', key).currency).toBe('gold');
  });

  it('returns a null balance when Nakama reports no wallet', () => {
    const { nk, key } = settled({ a: 10 });
    const real = nk.multiUpdate.bind(nk);
    nk.multiUpdate = (...args: Parameters<FakeNakama['multiUpdate']>) => ({ ...real(...args), walletUpdateAcks: [] });
    expect(claim(nk, 'a', key).balance).toBeNull();
  });
});

describe('pendingRewards and season_info', () => {
  it('lists unclaimed rewards newest first and drops claimed ones', () => {
    const nk = new FakeNakama();
    ensureLeaderboards(nk.asNk(), makeLogger(), config, {});
    const keys: string[] = [];
    for (let week = 0; week < 3; week++) {
      nk.leaderboardRecordWrite(W, 'a', 'name-a', 10 - week, 0, undefined, 'increment');
      const ended = nk.endPeriod();
      settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'hook');
      keys.push(W + ':' + ended);
    }
    const info = JSON.parse(seasonInfoRpc(player('a'), makeLogger(), nk.asNk(), ''));
    expect(info.pending_rewards.map((p: { reward_id: string }) => p.reward_id)).toEqual([keys[2], keys[1], keys[0]]);
    expect(info.pending_rewards[0]).toEqual({ reward_id: keys[2], season_id: W, ends_at: Number(keys[2].split(':')[1]), rank: 1, score: 8, gold: 500, currency: 'gold' });
    claim(nk, 'a', keys[1]);
    expect(pendingRewards(nk.asNk(), 'a').map((p) => p.reward_id)).toEqual([keys[2], keys[0]]);
  });

  it('is empty for a player with no rewards', () => {
    const { nk } = settled({ a: 10 });
    expect(pendingRewards(nk.asNk(), 'b')).toEqual([]);
  });

  const many = (nk: FakeNakama, count: number) => {
    for (let i = 0; i < count; i++) {
      nk.storage.set(nk.sk(REWARDS_COLLECTION, W + ':' + (1000000000 + i), 'a'), { value: { leaderboard_id: W, expiry: 1000000000 + i, rank: 1, score: 1, gold: 500, currency: 'gold' }, version: 'v', permissionRead: 1, permissionWrite: 0 });
    }
  };

  it('reads every page and shows the newest 100 when there are more', () => {
    const nk = new FakeNakama();
    many(nk, 650);
    const list = pendingRewards(nk.asNk(), 'a');
    expect(list).toHaveLength(100);
    expect(list[0].ends_at).toBe(1000000649);
    expect(list[99].ends_at).toBe(1000000550);
  });

  it('stops reading after 50 pages', () => {
    const nk = new FakeNakama();
    many(nk, 5100);
    const list = pendingRewards(nk.asNk(), 'a');
    expect(list[0].ends_at).toBe(1000004999);
  });

  it('copes with a list result that has no objects', () => {
    const nk = new FakeNakama();
    nk.storageList = () => ({}) as nkruntime.StorageObjectList;
    expect(pendingRewards(nk.asNk(), 'a')).toEqual([]);
  });
});
