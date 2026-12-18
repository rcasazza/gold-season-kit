import { pendingRewards, RETRY_GRACE_SEC, RETRY_INTERVAL_SEC, seasonClaimRpc } from '../src/claim';
import { getConfig } from '../src/config';
import { Code } from '../src/errors';
import { ensureLeaderboards } from '../src/leaderboard';
import { CLAIMS_COLLECTION, RESULTS_COLLECTION, RETRY_COLLECTION, REWARDS_COLLECTION, SYSTEM_USER_ID } from '../src/rewards';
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

  it('pays on the third attempt when two settlement re-runs rewrote the reward', () => {
    const { nk, key } = settled({ a: 10 });
    const realRead = nk.storageRead.bind(nk);
    let rewrites = 0;
    nk.storageRead = (reqs) => {
      const out = realRead(reqs);
      if (rewrites < 2 && reqs[0].collection === REWARDS_COLLECTION) nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))!.version = 'v-' + rewrites++;
      return out;
    };
    expect(claim(nk, 'a', key)).toEqual(expect.objectContaining({ granted: 500, balance: 500 }));
    expect(nk.calls.filter((c) => c === 'multiUpdate')).toHaveLength(3);
    expect(nk.wallets.get('a')).toEqual({ gold: 500 });
  });

  it('answers "try again" (code 14) and leaves nothing changed when the reward keeps changing', () => {
    const { nk, key } = settled({ a: 10 });
    const realRead = nk.storageRead.bind(nk);
    let n = 0;
    nk.storageRead = (reqs) => {
      const out = realRead(reqs);
      if (reqs[0].collection === REWARDS_COLLECTION) nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))!.version = 'v-' + n++;
      return out;
    };
    const logger = makeLogger();
    expectRpcError(() => seasonClaimRpc(player('a'), logger, nk.asNk(), JSON.stringify({ reward_id: key })), Code.UNAVAILABLE, 'season is still being settled, try again shortly');
    expect(nk.calls.filter((c) => c === 'multiUpdate')).toHaveLength(3);
    expect(nk.storage.get(nk.sk(CLAIMS_COLLECTION, key, 'a'))).toBeUndefined();
    expect(nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))).toBeDefined();
    expect(nk.wallets.get('a')).toBeUndefined();
    expect(logger.lines.some((l) => l.includes('kept changing'))).toBe(true);
  });

  it('checks a rewritten reward again and pays its amount, not the first one read', () => {
    const { nk, key } = settled({ a: 10 });
    const realRead = nk.storageRead.bind(nk);
    let bumped = false;
    nk.storageRead = (reqs) => {
      const out = realRead(reqs);
      if (!bumped && reqs[0].collection === RESULTS_COLLECTION) {
        bumped = true;
        // After the claim read the reward and snapshot, a re-run after a config change
        // rewrites both: a new reward amount, and a snapshot whose table agrees.
        const r = nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))!;
        r.value = { ...r.value, gold: 600 };
        r.version = 'rewritten';
        const snap = nk.storage.get(nk.sk(RESULTS_COLLECTION, key, SYSTEM_USER_ID))!;
        snap.value = { ...snap.value, payouts: [{ min_score: 1, gold: 600 }] };
      }
      return out;
    };
    expect(claim(nk, 'a', key)).toEqual(expect.objectContaining({ granted: 600, balance: 600 }));
    expect(nk.wallets.get('a')).toEqual({ gold: 600 });
  });

  it('keeps the snapshot it already read if a retry finds none', () => {
    const { nk, key } = settled({ a: 10 });
    const realRead = nk.storageRead.bind(nk);
    let bumped = false;
    nk.storageRead = (reqs) => {
      const out = realRead(reqs);
      if (!bumped && reqs[0].collection === RESULTS_COLLECTION) {
        bumped = true;
        nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))!.version = 'rewritten';
        nk.storage.delete(nk.sk(RESULTS_COLLECTION, key, SYSTEM_USER_ID));
      }
      return out;
    };
    expect(claim(nk, 'a', key)).toEqual(expect.objectContaining({ granted: 500, balance: 500 }));
    expect(nk.calls.filter((c) => c === 'multiUpdate')).toHaveLength(2);
  });

  it('refuses a rewritten reward that fails the check, instead of paying the first amount read', () => {
    const { nk, key } = settled({ a: 10 });
    const realRead = nk.storageRead.bind(nk);
    let bumped = false;
    nk.storageRead = (reqs) => {
      const out = realRead(reqs);
      if (!bumped && reqs[0].collection === RESULTS_COLLECTION) {
        bumped = true; // after the claim read the honest reward and the snapshot
        const r = nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))!;
        r.value = { ...r.value, gold: 9999 };
        r.version = 'rewritten';
      }
      return out;
    };
    expectRpcError(() => claim(nk, 'a', key), Code.INTERNAL, 'reward is invalid');
    expect(nk.calls.filter((c) => c === 'multiUpdate')).toHaveLength(1); // the first attempt ran, then the retry refused
    expect(nk.wallets.get('a')).toBeUndefined();
    expect(nk.storage.get(nk.sk(CLAIMS_COLLECTION, key, 'a'))).toBeUndefined();
  });

  it('answers not found when the reward vanished and no claim exists', () => {
    const { nk, key } = settled({ a: 10 });
    const realUpdate = nk.multiUpdate.bind(nk);
    nk.multiUpdate = (...args: Parameters<FakeNakama['multiUpdate']>) => {
      nk.storage.delete(nk.sk(REWARDS_COLLECTION, key, 'a'));
      return realUpdate(...args);
    };
    expectRpcError(() => claim(nk, 'a', key), Code.NOT_FOUND, 'reward not found');
    expect(nk.calls.filter((c) => c === 'multiUpdate')).toHaveLength(1);
    expect(nk.wallets.get('a')).toBeUndefined();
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
    const original = { ...nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))!.value };
    claim(nk, 'a', key);
    nk.storageWrite([{ collection: REWARDS_COLLECTION, key, userId: 'a', value: original }]); // a settlement re-run's leftover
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

  it('pays in the season currency recorded at settlement, even after the config changes', () => {
    const { nk, key } = settled({ a: 10 });
    const results = nk.storage.get(nk.sk(RESULTS_COLLECTION, key, SYSTEM_USER_ID))!;
    results.value = { ...results.value, currency: 'gems' };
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

  it('reports when the list was cut off, and only then', () => {
    const cut = (count: number) => {
      const nk = new FakeNakama();
      many(nk, count);
      let calls = 0;
      pendingRewards(nk.asNk(), 'a', () => calls++);
      return calls;
    };
    expect(cut(5100)).toBe(1);
    expect(cut(5001)).toBe(1);
    expect(cut(5000)).toBe(0);
    expect(cut(650)).toBe(0);
    expect(cut(0)).toBe(0);
  });

  it('loses nothing past 5,000: claiming the shown rewards brings the newest into view', () => {
    const nk = new FakeNakama();
    many(nk, 5100);
    const first = pendingRewards(nk.asNk(), 'a');
    expect(first.map((r) => r.ends_at)).toEqual(Array.from({ length: 100 }, (_, i) => 1000004999 - i));
    for (const r of first) nk.storage.delete(nk.sk(REWARDS_COLLECTION, r.reward_id, 'a')); // what claims do
    const next = pendingRewards(nk.asNk(), 'a');
    expect(next[0].ends_at).toBe(1000005099);
    expect(next[99].ends_at).toBe(1000005000);
  });

  it('season_info logs a warning when the list was cut off', () => {
    const nk = new FakeNakama();
    ensureLeaderboards(nk.asNk(), makeLogger(), config, {});
    many(nk, 5001);
    const logger = makeLogger();
    const info = JSON.parse(seasonInfoRpc(player('a'), logger, nk.asNk(), ''));
    expect(info.pending_rewards).toHaveLength(100);
    expect(logger.lines).toEqual(['player a has at least 5000 unclaimed rewards; season_info lists the newest of the oldest 5000 until some are claimed']);
  });

  it('season_info logs nothing for a normal list', () => {
    const nk = new FakeNakama();
    ensureLeaderboards(nk.asNk(), makeLogger(), config, {});
    many(nk, 3);
    const logger = makeLogger();
    seasonInfoRpc(player('a'), logger, nk.asNk(), '');
    expect(logger.lines).toEqual([]);
  });

  it('copes with a list result that has no objects', () => {
    const nk = new FakeNakama();
    nk.storageList = () => ({}) as nkruntime.StorageObjectList;
    expect(pendingRewards(nk.asNk(), 'a')).toEqual([]);
  });
});

describe('seasonClaimRpc refuses rewards the server never granted', () => {
  // What a client could create through the storage API before the storage hooks existed.
  const forge = (nk: FakeNakama, user: string, key: string, value: Record<string, unknown>) =>
    nk.storageWrite([{ collection: REWARDS_COLLECTION, key, userId: user, value, permissionRead: 1, permissionWrite: 0 }]);

  function refused(nk: FakeNakama, user: string, key: string, reason: RegExp) {
    const logger = makeLogger();
    expectRpcError(() => seasonClaimRpc(player(user), logger, nk.asNk(), JSON.stringify({ reward_id: key })), Code.INTERNAL, 'reward is invalid');
    expect(logger.lines.some((l) => l.startsWith('refused season reward ' + key + ' for ' + user + ': ') && reason.test(l))).toBe(true);
    expect(nk.wallets.get(user)).toBeUndefined();
    expect(nk.storage.get(nk.sk(CLAIMS_COLLECTION, key, user))).toBeUndefined();
  }

  it('an inflated amount for a real season and real score', () => {
    const { nk, key } = settled({ a: 10, b: 5 });
    forge(nk, 'b', key, { gold: 1000000, score: 5, rank: 1, currency: 'gold' });
    refused(nk, 'b', key, /gold 1000000 is not the 300 that score earned/);
  });

  it('a top-rank amount for a lower score (the rank field is not trusted)', () => {
    const { nk, key } = settled({ a: 10, b: 5 });
    forge(nk, 'b', key, { gold: 500, score: 5, rank: 1, currency: 'gold' });
    refused(nk, 'b', key, /gold 500 is not the 300 that score earned/);
  });

  it('a score the player did not have', () => {
    const { nk, key } = settled({ a: 10, b: 5 });
    forge(nk, 'b', key, { gold: 500, score: 10, rank: 1, currency: 'gold' });
    refused(nk, 'b', key, /score 10 is not the recorded 5/);
  });

  it('a season the player did not play', () => {
    const { nk, key } = settled({ a: 10 });
    forge(nk, 'c', key, { gold: 25, score: 1, rank: 2, currency: 'gold' });
    refused(nk, 'c', key, /player has no score in that season/);
  });

  it('another currency', () => {
    const { nk, key } = settled({ a: 10 });
    nk.storage.get(nk.sk(REWARDS_COLLECTION, key, 'a'))!.value.currency = 'gems';
    refused(nk, 'a', key, /currency gems is not the season currency gold/);
  });

  it('a leaderboard that does not exist', () => {
    const { nk, ended } = settled({ a: 10 });
    const key = 'made_up:' + ended;
    nk.storageWrite([{ collection: RESULTS_COLLECTION, key, userId: SYSTEM_USER_ID, value: { payouts: [] } }]);
    forge(nk, 'a', key, { gold: 500, score: 10, rank: 1, currency: 'gold' });
    refused(nk, 'a', key, /no such season/);
  });

  it('a leaderboard answer without the player, or with only other players, counts as no score', () => {
    for (const answer of [{}, { ownerRecords: [{ ownerId: 'someone-else', score: 10 }] }]) {
      const { nk, key } = settled({ a: 10 });
      nk.leaderboardRecordsList = () => answer as nkruntime.LeaderboardRecordList;
      refused(nk, 'a', key, /player has no score in that season/);
    }
  });

  it('a season that was never settled answers "try again" (code 14), not paid', () => {
    const { nk, ended } = settled({ a: 10 });
    const key = W + ':' + (ended + 604800);
    forge(nk, 'a', key, { gold: 500, score: 10, rank: 1, currency: 'gold' });
    expectRpcError(() => claim(nk, 'a', key), Code.UNAVAILABLE, 'season is still being settled, try again shortly');
    expect(nk.wallets.get('a')).toBeUndefined();
  });

  it('a season settled before 0.1.2 (no payout table) pays at most the largest configured reward', () => {
    const { nk, key } = settled({ a: 10, b: 5 });
    const results = nk.storage.get(nk.sk(RESULTS_COLLECTION, key, SYSTEM_USER_ID))!;
    const legacy = { ...results.value };
    delete legacy.payouts;
    delete legacy.currency;
    results.value = legacy;
    expect(claim(nk, 'a', key).granted).toBe(500);
    forge(nk, 'b', key, { gold: 501, score: 5, rank: 1, currency: 'gold' });
    refused(nk, 'b', key, /gold 501 is more than any reward/);
  });

  it('honest top players are paid when participation_gold equals a higher tier', () => {
    const odd = { ...config, rewards: { ...config.rewards, tiers: [{ max_rank: 1, gold: 500 }, { max_rank: 2, gold: 100 }], participation_gold: 500 } };
    const nk = new FakeNakama();
    ensureLeaderboards(nk.asNk(), makeLogger(), odd, {});
    for (const [u, s] of Object.entries({ a: 30, b: 20, c: 10 })) nk.leaderboardRecordWrite(W, u, 'name-' + u, s, 0, undefined, 'increment');
    const ended = nk.endPeriod();
    settleSeason(nk.asNk(), makeLogger(), odd, W, ended, 'hook');
    const key = W + ':' + ended;
    expect([claim(nk, 'a', key).granted, claim(nk, 'b', key).granted, claim(nk, 'c', key).granted]).toEqual([500, 100, 500]);
  });

  it('every honest reward in a season with ties and all tiers is paid', () => {
    const scores: Record<string, number> = {};
    for (let i = 1; i <= 60; i++) scores['p' + i] = 200 - i;
    scores.tie = 199; // ties p1 for rank 1
    const { nk, key } = settled(scores);
    let paid = 0;
    for (const u of Object.keys(scores)) paid += claim(nk, u, key).granted;
    expect(paid).toBe(500 * 2 + 300 + 150 * 7 + 75 * 40 + 25 * 11);
  });
});

describe('seasonClaimRpc finishes a settlement that failed part-way', () => {
  function partlySettled() {
    const nk = new FakeNakama();
    ensureLeaderboards(nk.asNk(), makeLogger(), config, {});
    nk.leaderboardRecordWrite(W, 'a', 'name-a', 10, 0, undefined, 'increment');
    nk.leaderboardRecordWrite(W, 'b', 'name-b', 5, 0, undefined, 'increment');
    const ended = nk.endPeriod();
    const realWrite = nk.storageWrite.bind(nk);
    nk.storageWrite = (reqs: nkruntime.StorageWriteRequest[]) => {
      if (reqs.some((r) => r.collection === REWARDS_COLLECTION && r.userId === 'b')) throw new Error('connection reset');
      return realWrite(reqs);
    };
    expect(() => settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'hook')).toThrow();
    return { nk, ended, key: W + ':' + ended, heal: () => (nk.storageWrite = realWrite) };
  }

  it('settles the season and pays once the problem has passed', () => {
    const { nk, key, heal } = partlySettled();
    heal();
    const logger = makeLogger();
    const out = JSON.parse(seasonClaimRpc(player('a'), logger, nk.asNk(), JSON.stringify({ reward_id: key })));
    expect(out.granted).toBe(500);
    expect(nk.storage.get(nk.sk(RESULTS_COLLECTION, key, SYSTEM_USER_ID))!.value.source).toBe('claim');
    expect(logger.lines).toContain('season ' + key + ' settled by a claim: settled');
    expect(claim(nk, 'b', key).granted).toBe(300);
  });

  it('answers "try again" (code 14) while the problem lasts, and logs why', () => {
    const { nk, key } = partlySettled();
    const logger = makeLogger();
    expectRpcError(() => seasonClaimRpc(player('a'), logger, nk.asNk(), JSON.stringify({ reward_id: key })), Code.UNAVAILABLE, 'season is still being settled, try again shortly');
    expect(logger.lines).toContain('season ' + key + ' settlement retry from a claim failed: connection reset');
    expect(nk.wallets.get('a')).toBeUndefined();
  });

  it('does not settle a period that has not ended, a non-kit leaderboard, or when the board lookup fails', () => {
    const { nk, ended } = partlySettled();
    const future = W + ':' + (ended + 604800);
    nk.storageWrite([{ collection: REWARDS_COLLECTION, key: future, userId: 'a', value: { gold: 500, score: 10 } }]);
    nk.calls = [];
    expectRpcError(() => claim(nk, 'a', future), Code.UNAVAILABLE, 'season is still being settled, try again shortly');
    expect(nk.calls).not.toContain('leaderboardRecordsList');
    const other = 'other_board:' + ended;
    nk.storageWrite([{ collection: REWARDS_COLLECTION, key: other, userId: 'a', value: { gold: 500, score: 10 } }]);
    nk.calls = [];
    expectRpcError(() => claim(nk, 'a', other), Code.UNAVAILABLE, 'season is still being settled, try again shortly');
    expect(nk.calls).not.toContain('leaderboardsGetId');
    nk.leaderboardsGetId = () => [];
    expectRpcError(() => claim(nk, 'a', W + ':' + ended), Code.UNAVAILABLE, 'season is still being settled, try again shortly');
    nk.leaderboardsGetId = () => {
      throw 'odd';
    };
    const logger = makeLogger();
    expectRpcError(() => seasonClaimRpc(player('a'), logger, nk.asNk(), JSON.stringify({ reward_id: W + ':' + ended })), Code.UNAVAILABLE, 'season is still being settled, try again shortly');
    expect(logger.lines).toContain('season ' + W + ':' + ended + ' settlement retry from a claim failed: odd');
  });

  it('leaves the normal run RETRY_GRACE_SEC after the period ends', () => {
    const { nk, key, ended, heal } = partlySettled();
    heal();
    const now = jest.spyOn(Date, 'now').mockReturnValue((ended + RETRY_GRACE_SEC - 1) * 1000);
    try {
      expectRpcError(() => claim(nk, 'a', key), Code.UNAVAILABLE, 'season is still being settled, try again shortly');
      expect(nk.storage.get(nk.sk(RETRY_COLLECTION, key, SYSTEM_USER_ID))).toBeUndefined();
      now.mockReturnValue((ended + RETRY_GRACE_SEC) * 1000);
      expect(claim(nk, 'a', key).granted).toBe(500);
    } finally {
      now.mockRestore();
    }
  });

  it('retries at most once per RETRY_INTERVAL_SEC per season, across players', () => {
    const { nk, key, ended } = partlySettled();
    const t0 = ended + 3600;
    const now = jest.spyOn(Date, 'now').mockReturnValue(t0 * 1000);
    try {
      let settles = 0;
      const realList = nk.leaderboardRecordsList.bind(nk);
      nk.leaderboardRecordsList = (...args: Parameters<FakeNakama['leaderboardRecordsList']>) => {
        if (args[1] === undefined) settles++; // settlement lists the whole period; the claim check passes owners
        return realList(...args);
      };
      expectRpcError(() => claim(nk, 'a', key), Code.UNAVAILABLE, 'season is still being settled, try again shortly');
      expectRpcError(() => claim(nk, 'a', key), Code.UNAVAILABLE, 'season is still being settled, try again shortly');
      now.mockReturnValue((t0 + RETRY_INTERVAL_SEC - 1) * 1000);
      expectRpcError(() => claim(nk, 'a', key), Code.UNAVAILABLE, 'season is still being settled, try again shortly');
      expect(settles).toBe(1);
      expect(nk.storage.get(nk.sk(RETRY_COLLECTION, key, SYSTEM_USER_ID))!.value).toEqual({ at: t0 });
      now.mockReturnValue((t0 + RETRY_INTERVAL_SEC) * 1000);
      expectRpcError(() => claim(nk, 'a', key), Code.UNAVAILABLE, 'season is still being settled, try again shortly');
      expect(settles).toBe(2);
    } finally {
      now.mockRestore();
    }
  });

  it('skips the retry when another claim wins the marker', () => {
    const { nk, key, heal } = partlySettled();
    heal();
    const realWrite = nk.storageWrite.bind(nk);
    nk.storageWrite = (reqs: nkruntime.StorageWriteRequest[]) => {
      if (reqs[0].collection === RETRY_COLLECTION) throw new Error('Storage write rejected - version check failed.');
      return realWrite(reqs);
    };
    expectRpcError(() => claim(nk, 'a', key), Code.UNAVAILABLE, 'season is still being settled, try again shortly');
    expect(nk.storage.get(nk.sk(RESULTS_COLLECTION, key, SYSTEM_USER_ID))).toBeUndefined();
  });

  it('does not settle a period from before the leaderboard existed', () => {
    const { nk, ended } = partlySettled();
    const old = W + ':' + (ended - 604800 * 3);
    nk.storageWrite([{ collection: REWARDS_COLLECTION, key: old, userId: 'a', value: { gold: 500, score: 10 } }]);
    nk.calls = [];
    expectRpcError(() => claim(nk, 'a', old), Code.UNAVAILABLE, 'season is still being settled, try again shortly');
    expect(nk.calls).not.toContain('leaderboardRecordsList');
  });
});
