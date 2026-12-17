import { getConfig } from '../src/config';
import { Code } from '../src/errors';
import { ensureLeaderboards } from '../src/leaderboard';
import { CLAIMS_COLLECTION, RESULTS_COLLECTION, REWARDS_COLLECTION, SYSTEM_USER_ID } from '../src/rewards';
import { CATCH_UP_PERIODS, kitLeaderboardIds, listPeriod, onLeaderboardReset, settleEarlier, seasonSettleRpc, settleLatest, settleOnStartup, settleSeason } from '../src/settle';
import { FakeNakama } from './fakeNakama';
import { expectRpcError, makeCtx, makeLogger } from './helpers';

const config = getConfig();
const W = 'gold_season_v1';
const T = 'gold_season_test_v1';
const DEV = { DEV_MODE: 'true' };

function setup(env: Record<string, string> = DEV) {
  const nk = new FakeNakama();
  ensureLeaderboards(nk.asNk(), makeLogger(), config, env);
  return nk;
}

function score(nk: FakeNakama, board: string, user: string, gold: number) {
  nk.leaderboardRecordWrite(board, user, 'name-' + user, gold, 0, undefined, 'increment');
}

const reward = (nk: FakeNakama, key: string, user: string) => nk.storage.get(nk.sk(REWARDS_COLLECTION, key, user));
const results = (nk: FakeNakama, key: string) => nk.storage.get(nk.sk(RESULTS_COLLECTION, key, SYSTEM_USER_ID));

describe('kitLeaderboardIds', () => {
  it('is the weekly board normally and both in dev mode', () => {
    expect(kitLeaderboardIds(config, {})).toEqual([W]);
    expect(kitLeaderboardIds(config, DEV)).toEqual([W, T]);
  });
});

describe('listPeriod', () => {
  it('pages through all records of an ended period with the same expiry', () => {
    const nk = setup();
    for (let i = 0; i < 2500; i++) score(nk, W, 'u' + String(i).padStart(4, '0'), (i % 50) + 1);
    const ended = nk.endPeriod();
    score(nk, W, 'new', 5); // current period, must not appear
    const all = listPeriod(nk.asNk(), W, ended);
    expect(all).toHaveLength(2500);
    expect(nk.calls.filter((c) => c === 'leaderboardRecordsList')).toHaveLength(3);
    expect(all[0].score).toBe(50);
    expect(all.some((r) => r.ownerId === 'new')).toBe(false);
  });

  it('copes with a page result that is null', () => {
    const nk = setup();
    nk.leaderboardRecordsList = () => null as never;
    expect(listPeriod(nk.asNk(), W, 1)).toEqual([]);
  });

  it('returns [] for a period with no records', () => {
    expect(listPeriod(setup().asNk(), W, 123)).toEqual([]);
  });
});

describe('settleSeason', () => {
  it('rewards by tier, snapshots, and notifies (T6)', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    score(nk, W, 'b', 5);
    const ended = nk.endPeriod();
    const key = W + ':' + ended;
    const logger = makeLogger();
    expect(settleSeason(nk.asNk(), logger, config, W, ended, 'hook')).toEqual({ leaderboard_id: W, expiry: ended, status: 'settled', source: 'hook' });

    expect(reward(nk, key, 'a')).toEqual(expect.objectContaining({ value: { leaderboard_id: W, expiry: ended, rank: 1, score: 10, gold: 500, currency: 'gold' }, permissionRead: 1, permissionWrite: 0 }));
    expect(reward(nk, key, 'b')!.value).toEqual(expect.objectContaining({ rank: 2, gold: 300 }));
    expect(results(nk, key)).toEqual(expect.objectContaining({ permissionRead: 0, permissionWrite: 0 }));
    expect(results(nk, key)!.value).toEqual(expect.objectContaining({
      leaderboard_id: W, expiry: ended, source: 'hook', participants: 2, rewarded: 2,
      top: [{ rank: 1, user_id: 'a', username: 'name-a', score: 10 }, { rank: 2, user_id: 'b', username: 'name-b', score: 5 }],
    }));
    expect(nk.notifications).toEqual([
      { userId: 'a', subject: 'Season ended', code: 100, persistent: true, content: { reward_id: key, season_id: W, expiry: ended, rank: 1, score: 10, gold: 500, currency: 'gold' } },
      expect.objectContaining({ userId: 'b', content: expect.objectContaining({ rank: 2, gold: 300 }) }),
    ]);
    expect(logger.lines).toContain('season ' + key + ' settled by hook: 2 participants, 2 rewarded');
  });

  it('gives tied players the same rank and reward', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    score(nk, W, 'b', 7);
    score(nk, W, 'c', 7);
    score(nk, W, 'd', 5);
    const ended = nk.endPeriod();
    settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'hook');
    const key = W + ':' + ended;
    expect(['a', 'b', 'c', 'd'].map((u) => [reward(nk, key, u)!.value.rank, reward(nk, key, u)!.value.gold])).toEqual([[1, 500], [2, 300], [2, 300], [4, 150]]);
  });

  it('handles 120 players: top 100 in the snapshot, everyone rewarded, writes batched', () => {
    const nk = setup();
    for (let i = 0; i < 120; i++) score(nk, W, 'p' + String(i).padStart(3, '0'), 200 - i);
    const ended = nk.endPeriod();
    nk.calls = [];
    settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'rpc');
    const key = W + ':' + ended;
    expect(results(nk, key)!.value.top).toHaveLength(100);
    expect(results(nk, key)!.value.participants).toBe(120);
    expect(reward(nk, key, 'p119')!.value).toEqual(expect.objectContaining({ rank: 120, gold: 25 }));
    expect(reward(nk, key, 'p049')!.value.gold).toBe(75);
    expect(reward(nk, key, 'p050')!.value.gold).toBe(25);
    expect(nk.notifications).toHaveLength(120);
    // 2 reward batches + 1 results write; 2 notification batches.
    expect(nk.calls.filter((c) => c === 'storageWrite')).toHaveLength(3);
    expect(nk.calls.filter((c) => c === 'notificationsSend')).toHaveLength(2);
  });

  it('returns empty and writes nothing for a period with no records', () => {
    const nk = setup();
    const ended = nk.endPeriod();
    nk.calls = [];
    expect(settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'hook').status).toBe('empty');
    expect(nk.calls).not.toContain('storageWrite');
    expect(nk.notifications).toEqual([]);
  });

  it('T8 duplicate guard: a second run is already_settled and changes nothing', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    const ended = nk.endPeriod();
    settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'hook');
    nk.calls = [];
    expect(settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'startup')).toEqual({ leaderboard_id: W, expiry: ended, status: 'already_settled', source: 'hook' });
    expect(nk.calls).toEqual(['storageRead']);
    expect(nk.notifications).toHaveLength(1);
  });

  it('a run that loses the race for the snapshot sends no notifications', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    const ended = nk.endPeriod();
    const key = W + ':' + ended;
    const realWrite = nk.storageWrite.bind(nk);
    nk.storageWrite = (reqs) => {
      if (reqs[0].collection === RESULTS_COLLECTION) {
        realWrite([{ ...reqs[0], value: { source: 'startup' } }]); // the other run wins
      }
      return realWrite(reqs);
    };
    expect(settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'hook')).toEqual({ leaderboard_id: W, expiry: ended, status: 'already_settled', source: 'startup' });
    expect(nk.notifications).toEqual([]);
    expect(reward(nk, key, 'a')!.value.gold).toBe(500);
  });

  it('rethrows other errors from the snapshot write', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    const ended = nk.endPeriod();
    const realWrite = nk.storageWrite.bind(nk);
    nk.storageWrite = (reqs) => {
      if (reqs[0].collection === RESULTS_COLLECTION) throw new Error('db down');
      return realWrite(reqs);
    };
    expect(() => settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'hook')).toThrow('db down');
  });

  it('a re-run after a crash before the snapshot rewards again, once, and notifies once', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    score(nk, W, 'b', 5);
    const ended = nk.endPeriod();
    const realWrite = nk.storageWrite.bind(nk);
    nk.storageWrite = (reqs) => {
      if (reqs[0].collection === RESULTS_COLLECTION) throw new Error('crash');
      return realWrite(reqs);
    };
    expect(() => settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'hook')).toThrow('crash');
    nk.storageWrite = realWrite;
    expect(settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'startup').status).toBe('settled');
    expect(nk.notifications).toHaveLength(2);
    expect(reward(nk, W + ':' + ended, 'a')!.value.gold).toBe(500);
  });

  it('a re-run does not recreate a reward that was already claimed', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    score(nk, W, 'b', 5);
    const ended = nk.endPeriod();
    const key = W + ':' + ended;
    // First run crashed before the snapshot, then "a" claimed (claim written, reward deleted).
    nk.storageWrite([{ collection: CLAIMS_COLLECTION, key, userId: 'a', value: { gold: 500 } }]);
    settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'startup');
    expect(reward(nk, key, 'a')).toBeUndefined();
    expect(reward(nk, key, 'b')!.value.gold).toBe(300);
    expect(nk.notifications.map((n) => n.userId)).toEqual(['b']);
  });

  it('a re-run where every rewarded player already claimed writes no rewards', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    const ended = nk.endPeriod();
    const key = W + ':' + ended;
    nk.storageWrite([{ collection: CLAIMS_COLLECTION, key, userId: 'a', value: { gold: 500 } }]);
    nk.calls = [];
    expect(settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'startup').status).toBe('settled');
    expect(nk.calls.filter((c) => c === 'storageWrite')).toHaveLength(1); // the snapshot only
    expect(reward(nk, key, 'a')).toBeUndefined();
  });

  it('reports already_settled with a null source when the winning snapshot cannot be read back', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    const ended = nk.endPeriod();
    const realWrite = nk.storageWrite.bind(nk);
    nk.storageWrite = (reqs) => {
      if (reqs[0].collection === RESULTS_COLLECTION) throw new Error('Storage write rejected - version check failed.');
      return realWrite(reqs);
    };
    expect(settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'hook')).toEqual({ leaderboard_id: W, expiry: ended, status: 'already_settled', source: null });
  });

  it('skips a deleted account and still rewards and notifies everyone else', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    score(nk, W, 'gone', 7);
    score(nk, W, 'b', 5);
    const ended = nk.endPeriod();
    nk.deletedUsers.add('gone');
    const logger = makeLogger();
    expect(settleSeason(nk.asNk(), logger, config, W, ended, 'hook').status).toBe('settled');
    const key = W + ':' + ended;
    expect(reward(nk, key, 'a')!.value.gold).toBe(500);
    expect(reward(nk, key, 'b')!.value).toEqual(expect.objectContaining({ rank: 3, gold: 300 }));
    expect(reward(nk, key, 'gone')).toBeUndefined();
    expect(nk.notifications.map((n) => n.userId)).toEqual(['a', 'b']);
    expect(logger.lines.filter((l) => l.includes('skipped deleted account gone'))).toHaveLength(1);
    expect(logger.lines.filter((l) => l.includes('skipped one item'))).toHaveLength(1); // its notification
    expect(logger.lines.filter((l) => l.includes('retrying one at a time'))).toHaveLength(2);
  });

  it('stops without settling when a reward write fails for an account that exists, so a re-run pays everyone', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    score(nk, W, 'b', 5);
    const ended = nk.endPeriod();
    const key = W + ':' + ended;
    const realWrite = nk.storageWrite.bind(nk);
    let failing = true;
    nk.storageWrite = (reqs: nkruntime.StorageWriteRequest[]) => {
      if (failing && reqs.some((r) => r.collection === REWARDS_COLLECTION && r.userId === 'b')) throw new Error('connection reset');
      return realWrite(reqs);
    };
    const logger = makeLogger();
    expect(() => settleSeason(nk.asNk(), logger, config, W, ended, 'hook')).toThrow('connection reset');
    expect(nk.storage.get(nk.sk(RESULTS_COLLECTION, key, SYSTEM_USER_ID))).toBeUndefined(); // not marked settled
    expect(nk.notifications).toEqual([]);
    failing = false;
    expect(settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'rpc').status).toBe('settled');
    expect(reward(nk, key, 'a')!.value.gold).toBe(500);
    expect(reward(nk, key, 'b')!.value.gold).toBe(300);
  });

  it('stops without settling when the deleted-account check itself fails', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    score(nk, W, 'gone', 7);
    const ended = nk.endPeriod();
    nk.deletedUsers.add('gone');
    nk.usersGetIdError = new Error('db down');
    expect(() => settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'hook')).toThrow('db down');
    expect(nk.storage.get(nk.sk(RESULTS_COLLECTION, W + ':' + ended, SYSTEM_USER_ID))).toBeUndefined();
  });

  it('records the season currency and payout table in the results snapshot', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    score(nk, W, 'b', 10);
    score(nk, W, 'c', 5);
    const ended = nk.endPeriod();
    settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'hook');
    const snap = nk.storage.get(nk.sk(RESULTS_COLLECTION, W + ':' + ended, SYSTEM_USER_ID))!.value;
    expect(snap.currency).toBe('gold');
    expect(snap.payouts).toEqual([{ min_score: 10, gold: 500 }, { min_score: 5, gold: 300 }]);
  });

  it('sends notifications Nakama accepts (no null senderId)', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    const ended = nk.endPeriod();
    const logger = makeLogger();
    settleSeason(nk.asNk(), logger, config, W, ended, 'hook');
    expect(nk.notifications).toHaveLength(1);
    expect(nk.notifications[0]).not.toHaveProperty('senderId');
    expect(logger.lines.filter((l) => l.includes('notifications'))).toEqual([]);
  });

  it('still settles when notifications fail entirely', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    const ended = nk.endPeriod();
    nk.notificationsError = new Error('notify down');
    const logger = makeLogger();
    expect(settleSeason(nk.asNk(), logger, config, W, ended, 'hook').status).toBe('settled');
    expect(results(nk, W + ':' + ended)).toBeDefined();
    expect(logger.lines.some((l) => l.includes('notifications: skipped one item: notify down'))).toBe(true);
  });

  it('uses the stored source, or null when the snapshot has none', () => {
    const nk = setup();
    const ended = nk.endPeriod();
    nk.storageWrite([{ collection: RESULTS_COLLECTION, key: W + ':' + ended, userId: SYSTEM_USER_ID, value: {} }]);
    expect(settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'rpc').source).toBeNull();
  });

  it('does not reward a player with a zero score outside the tiers', () => {
    const nk = setup();
    for (let i = 0; i < 50; i++) score(nk, W, 'p' + String(i).padStart(2, '0'), 100 - i);
    score(nk, W, 'zero', 0);
    const ended = nk.endPeriod();
    settleSeason(nk.asNk(), makeLogger(), config, W, ended, 'hook');
    expect(reward(nk, W + ':' + ended, 'zero')).toBeUndefined();
    expect(results(nk, W + ':' + ended)!.value).toEqual(expect.objectContaining({ participants: 51, rewarded: 50 }));
  });
});

describe('settleLatest and startup', () => {
  it('settles the most recent ended period', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    const ended = nk.endPeriod();
    expect(settleLatest(nk.asNk(), makeLogger(), config, W, 'startup')).toEqual({ leaderboard_id: W, expiry: ended, status: 'settled', source: 'startup' });
  });

  it('skips a period that ended before the leaderboard existed', () => {
    const nk = setup();
    nk.boards.get(W)!.createTime = nk.boards.get(W)!.prevReset!;
    expect(settleLatest(nk.asNk(), makeLogger(), config, W, 'startup').status).toBe('skipped');
  });

  it('skips when prevReset is missing', () => {
    const nk = setup();
    nk.boards.get(W)!.prevReset = 0;
    expect(settleLatest(nk.asNk(), makeLogger(), config, W, 'startup')).toEqual({ leaderboard_id: W, expiry: null, status: 'skipped', source: null });
  });

  it.each([['empty', () => []], ['null', () => null]])('throws when the leaderboard is missing (%s)', (_l, r) => {
    const nk = setup();
    nk.leaderboardsGetId = r as never;
    expect(() => settleLatest(nk.asNk(), makeLogger(), config, W, 'startup')).toThrow('leaderboard gold_season_v1 not found');
  });

  it('settleOnStartup checks each kit board and logs', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    score(nk, T, 'b', 10);
    nk.endPeriod();
    const logger = makeLogger();
    settleOnStartup(nk.asNk(), logger, DEV);
    expect(logger.lines.filter((l) => l.startsWith('startup season check'))).toEqual([
      'startup season check gold_season_v1: settled',
      'startup season check gold_season_test_v1: settled',
    ]);
  });

  it('settleOnStartup never throws and keeps going after a failure', () => {
    const nk = setup();
    const real = nk.leaderboardsGetId.bind(nk);
    nk.leaderboardsGetId = (ids) => { if (ids[0] === W) throw new Error('boom'); return real(ids); };
    const logger = makeLogger();
    expect(() => settleOnStartup(nk.asNk(), logger, DEV)).not.toThrow();
    expect(logger.lines).toContain('startup season check gold_season_v1 failed: boom (run season_settle to retry)');
    expect(logger.lines).toContain('startup season check gold_season_test_v1: empty');
  });

  it('settleOnStartup logs non-Error throws', () => {
    const nk = setup();
    nk.leaderboardsGetId = () => { throw 'plain'; };
    const logger = makeLogger();
    settleOnStartup(nk.asNk(), logger, {});
    expect(logger.lines).toContain('startup season check gold_season_v1 failed: plain (run season_settle to retry)');
  });
});

describe('onLeaderboardReset', () => {
  const board = (id: string) => ({ id }) as nkruntime.Leaderboard;

  it('settles the ended period of a kit leaderboard using `reset`', () => {
    const nk = setup();
    score(nk, T, 'a', 10);
    const ended = nk.endPeriod(60);
    onLeaderboardReset(makeCtx({ env: DEV }), makeLogger(), nk.asNk(), board(T), ended);
    expect(reward(nk, T + ':' + ended, 'a')!.value.gold).toBe(500);
    expect(results(nk, T + ':' + ended)!.value.source).toBe('hook');
  });

  it('ignores other leaderboards', () => {
    const nk = setup();
    nk.calls = [];
    onLeaderboardReset(makeCtx({ env: DEV }), makeLogger(), nk.asNk(), board('other'), 1);
    expect(nk.calls).toEqual([]);
  });

  it('ignores the test leaderboard when not in dev mode', () => {
    const nk = setup();
    nk.calls = [];
    onLeaderboardReset(makeCtx({ env: {} }), makeLogger(), nk.asNk(), board(T), 1);
    expect(nk.calls).toEqual([]);
  });

  it('logs at debug level for an empty period', () => {
    const nk = setup();
    const logger = makeLogger();
    onLeaderboardReset(makeCtx({ env: DEV }), logger, nk.asNk(), board(T), nk.endPeriod(60));
    expect(logger.lines.some((l) => l.endsWith('reset hook: empty'))).toBe(true);
  });

  it('never throws; logs the failure', () => {
    const nk = setup();
    nk.storageRead = () => { throw new Error('db down'); };
    const logger = makeLogger();
    expect(() => onLeaderboardReset(makeCtx({ env: {} }), logger, nk.asNk(), board(W), 1766361600)).not.toThrow();
    expect(logger.lines).toContain(
      'season gold_season_v1:1766361600 settlement failed in reset hook: db down (retried at the next reset, startup or claim; or run season_settle with {"leaderboard_id":"gold_season_v1","expiry":1766361600})',
    );
  });
});

describe('seasonSettleRpc', () => {
  const server = (env: Record<string, string> = DEV) => {
    const ctx = makeCtx({ env });
    delete (ctx as { userId?: string }).userId;
    return ctx;
  };
  const call = (nk: FakeNakama, payload: string, ctx = server()) => JSON.parse(seasonSettleRpc(ctx, makeLogger(), nk.asNk(), payload));

  it('with no input settles the latest period of each kit board, then reports already_settled', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    const ended = nk.endPeriod();
    expect(call(nk, '')).toEqual({ results: [
      { leaderboard_id: W, expiry: ended, status: 'settled', source: 'rpc' },
      { leaderboard_id: T, expiry: ended, status: 'empty', source: null },
    ] });
    expect(call(nk, '{}').results[0]).toEqual({ leaderboard_id: W, expiry: ended, status: 'already_settled', source: 'rpc' });
  });

  it('settles an explicit older period', () => {
    const nk = setup();
    score(nk, W, 'a', 10);
    const first = nk.endPeriod();
    nk.endPeriod();
    expect(call(nk, JSON.stringify({ leaderboard_id: W, expiry: first })).results).toEqual([{ leaderboard_id: W, expiry: first, status: 'settled', source: 'rpc' }]);
  });

  it('rejects player calls', () => {
    expectRpcError(() => call(setup(), '{}', makeCtx({ env: DEV })), Code.PERMISSION_DENIED, 'season_settle is server-only');
  });

  it.each([
    ['unknown field', { foo: 1 }, 'unknown field: foo'],
    ['unknown leaderboard', { leaderboard_id: 'other', expiry: 1 }, 'leaderboard_id must be one of: gold_season_v1, gold_season_test_v1'],
    ['leaderboard id missing', { expiry: 1 }, /leaderboard_id must be one of/],
    ['leaderboard id not a string', { leaderboard_id: 5, expiry: 1 }, /leaderboard_id must be one of/],
  ])('rejects %s', (_l, input, message) => {
    expectRpcError(() => call(setup(), JSON.stringify(input)), Code.INVALID_ARGUMENT, message as string | RegExp);
  });

  it('rejects the test leaderboard when not in dev mode', () => {
    expectRpcError(() => call(setup({}), JSON.stringify({ leaderboard_id: T, expiry: 1 }), server({})), Code.INVALID_ARGUMENT, 'leaderboard_id must be one of: gold_season_v1');
  });

  it.each([
    ['missing', (_nk: FakeNakama) => undefined],
    ['a string', (nk: FakeNakama) => String(nk.boards.get(W)!.prevReset)],
    ['a fraction', (nk: FakeNakama) => nk.boards.get(W)!.prevReset! + 0.5],
    ['zero', () => 0],
    ['negative', () => -5],
    ['at createTime', (nk: FakeNakama) => nk.boards.get(W)!.createTime],
    ['in the future', (nk: FakeNakama) => nk.boards.get(W)!.prevReset! + 1],
    ['the current period end', (nk: FakeNakama) => nk.boards.get(W)!.nextReset],
  ])('rejects an expiry that is %s', (_l, value) => {
    const nk = setup();
    expectRpcError(() => call(nk, JSON.stringify({ leaderboard_id: W, expiry: value(nk) })), Code.INVALID_ARGUMENT, 'expiry must be the end time of a finished period of gold_season_v1');
  });

  it('accepts expiry exactly at prevReset and just after createTime', () => {
    const nk = setup();
    const b = nk.boards.get(W)!;
    expect(call(nk, JSON.stringify({ leaderboard_id: W, expiry: b.prevReset })).results[0].status).toBe('empty');
    expect(call(nk, JSON.stringify({ leaderboard_id: W, expiry: b.createTime + 1 })).results[0].status).toBe('empty');
  });

  it('rejects when the leaderboard cannot be read', () => {
    const nk = setup();
    nk.leaderboardsGetId = () => [];
    expectRpcError(() => call(nk, JSON.stringify({ leaderboard_id: W, expiry: 5 })), Code.INVALID_ARGUMENT);
  });

  it('rejects when the leaderboard has no prevReset', () => {
    const nk = setup();
    nk.boards.get(W)!.prevReset = 0;
    expectRpcError(() => call(nk, JSON.stringify({ leaderboard_id: W, expiry: nk.boards.get(W)!.createTime + 1 })), Code.INVALID_ARGUMENT);
  });
});

describe('catching up a season whose settlement failed', () => {
  const board = (id: string) => ({ id }) as nkruntime.Leaderboard;

  // A season whose reward write failed for an existing account: rewards partly written, no snapshot.
  function failedSeason() {
    const nk = setup();
    score(nk, W, 'a', 10);
    score(nk, W, 'b', 5);
    const ended = nk.endPeriod();
    const realWrite = nk.storageWrite.bind(nk);
    nk.storageWrite = (reqs: nkruntime.StorageWriteRequest[]) => {
      if (reqs.some((r) => r.collection === REWARDS_COLLECTION && r.userId === 'b')) throw new Error('connection reset');
      return realWrite(reqs);
    };
    onLeaderboardReset(makeCtx({ env: {} }), makeLogger(), nk.asNk(), board(W), ended);
    expect(results(nk, W + ':' + ended)).toBeUndefined();
    nk.storageWrite = realWrite;
    return { nk, ended, key: W + ':' + ended };
  }

  it('the next reset settles the earlier failed season too', () => {
    const { nk, key } = failedSeason();
    const next = nk.endPeriod();
    const logger = makeLogger();
    onLeaderboardReset(makeCtx({ env: {} }), logger, nk.asNk(), board(W), next);
    expect(results(nk, key)!.value.source).toBe('hook');
    expect(reward(nk, key, 'b')!.value.gold).toBe(300);
    expect(logger.lines).toContain('season ' + key + ' settled late by the hook catch-up');
  });

  it('the startup check settles it', () => {
    const { nk, key } = failedSeason();
    nk.endPeriod();
    const logger = makeLogger();
    settleOnStartup(nk.asNk(), logger, {});
    expect(results(nk, key)!.value.source).toBe('startup');
    expect(logger.lines).toContain('season ' + key + ' settled late by the startup catch-up');
  });

  it('looks back at most CATCH_UP_PERIODS periods and stops at the board creation', () => {
    const nk = setup();
    const ends: number[] = [];
    for (let i = 0; i < 7; i++) ends.push(nk.endPeriod());
    nk.cronPrevCalls = [];
    settleEarlier(nk.asNk(), makeLogger(), config, W, ends[6], 'hook');
    // Asks for the match before each period end in turn: ends[6], ends[5], ... CATCH_UP_PERIODS times.
    const asked = [];
    for (let k = 0; k < CATCH_UP_PERIODS; k++) asked.push([config.season.reset_cron, ends[6 - k] - 1]);
    expect(nk.cronPrevCalls).toEqual(asked);
    const young = setup(DEV);
    const first = young.endPeriod();
    young.cronPrevCalls = [];
    settleEarlier(young.asNk(), makeLogger(), config, T, first, 'hook');
    // The board was created an hour before the period that ended before `first`: that one is
    // checked, and the one before it is older than the board, so the walk stops.
    expect(young.cronPrevCalls).toEqual([[config.season.test_reset_cron, first - 1], [config.season.test_reset_cron, first - 604800 - 1]]);
  });

  it('the startup check still catches up earlier periods when the latest one fails', () => {
    const { nk, key } = failedSeason();
    const next = nk.endPeriod();
    const realRead = nk.storageRead.bind(nk);
    nk.storageRead = (reqs: nkruntime.StorageReadRequest[]) => {
      if (reqs.some((r) => r.key === W + ':' + next)) throw new Error('db hiccup');
      return realRead(reqs);
    };
    const logger = makeLogger();
    settleOnStartup(nk.asNk(), logger, {});
    expect(logger.lines).toContain('startup season check ' + W + ' failed: db hiccup (run season_settle to retry)');
    expect(results(nk, key)!.value.source).toBe('startup');
  });

  it('the startup check skips the catch-up when the board cannot be read', () => {
    const nk = setup();
    nk.endPeriod();
    for (const lookup of [() => [], () => { throw new Error('db down'); }]) {
      nk.leaderboardsGetId = lookup as never;
      nk.cronPrevCalls = [];
      settleOnStartup(nk.asNk(), makeLogger(), {});
      expect(nk.cronPrevCalls).toEqual([]);
    }
  });

  it('logs the exact season_settle call when a catch-up still fails, and keeps going', () => {
    const { nk, key, ended } = failedSeason();
    nk.storageWriteError = new Error('db down');
    const next = nk.endPeriod();
    const logger = makeLogger();
    settleEarlier(nk.asNk(), logger, config, W, next, 'hook');
    expect(logger.lines).toContain('season ' + key + ' still unsettled: db down (run season_settle with {"leaderboard_id":"' + W + '","expiry":' + ended + '})');
    expect(nk.cronPrevCalls.length).toBeGreaterThan(1);
  });

  it('never throws: a missing board, a failing lookup, a failing or stuck cron', () => {
    const nk = setup();
    const ended = nk.endPeriod();
    const logger = makeLogger();
    expect(() => settleEarlier(nk.asNk(), logger, config, 'missing', ended, 'hook')).not.toThrow();
    nk.cronPrevError = new Error('bad cron');
    settleEarlier(nk.asNk(), logger, config, W, ended, 'hook');
    expect(logger.lines).toContain('season ' + W + ' catch-up skipped: bad cron');
    nk.cronPrevError = null;
    let asked = 0;
    nk.cronPrev = () => {
      asked++;
      return ended; // not earlier: must not loop
    };
    nk.calls = [];
    settleEarlier(nk.asNk(), logger, config, W, ended, 'hook');
    expect(asked).toBe(1);
    expect(nk.calls).toEqual([]);
    nk.leaderboardsGetId = () => {
      throw new Error('db down');
    };
    settleEarlier(nk.asNk(), logger, config, W, ended, 'hook');
    expect(logger.lines).toContain('season ' + W + ' catch-up skipped: db down');
  });
});
