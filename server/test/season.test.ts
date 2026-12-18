import * as configModule from '../src/config';
import { getConfig } from '../src/config';
import { Code } from '../src/errors';
import { ensureLeaderboards } from '../src/leaderboard';
import { RATE_LIMIT_COLLECTION, RATE_LIMIT_KEY, seasonInfoRpc, seasonSubmitRpc, takeSubmitSlot, validateGold } from '../src/season';
import { FakeNakama } from './fakeNakama';
import { expectRpcError, makeCtx, makeLogger } from './helpers';

const config = getConfig();
const WEEKLY = 'gold_season_v1';
const TEST = 'gold_season_test_v1';
const GOLD_MESSAGE = 'gold must be an integer from 1 to 50';
let now = 1765900000000;

beforeEach(() => {
  now = 1765900000000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => jest.restoreAllMocks());

function setup() {
  const nk = new FakeNakama();
  ensureLeaderboards(nk.asNk(), makeLogger(), config, { DEV_MODE: 'true' });
  return nk;
}

function player(id: string, extra: object = {}) {
  return makeCtx({ userId: id, username: 'name-' + id, ...extra });
}

function submit(nk: FakeNakama, ctx: nkruntime.Context, gold: unknown) {
  return JSON.parse(seasonSubmitRpc(ctx, makeLogger(), nk.asNk(), JSON.stringify({ gold })));
}

function info(nk: FakeNakama, ctx: nkruntime.Context, payload = '') {
  return JSON.parse(seasonInfoRpc(ctx, makeLogger(), nk.asNk(), payload));
}

describe('validateGold', () => {
  it.each([1, 25, 50, 5.0])('accepts %p', (g) => expect(validateGold({ gold: g }, config)).toBe(g));

  it.each([
    ['0', 0], ['-1', -1], ['-0', -0], ['51', 51], ['2.5', 2.5], ['1e-3', 1e-3], ['Infinity', Infinity], ['NaN', NaN],
    ['"5"', '5'], ['""', ''], ['null', null], ['true', true], ['[]', []], ['{}', {}], ['missing', undefined],
  ])('rejects %s', (_l, g) => {
    expectRpcError(() => validateGold(g === undefined ? {} : { gold: g }, config), Code.INVALID_ARGUMENT, GOLD_MESSAGE);
  });

  it('builds the message from config', () => {
    const custom = { ...config, submit: { ...config.submit, min_gold: 5, max_gold: 9 } };
    expectRpcError(() => validateGold({ gold: 4 }, custom), Code.INVALID_ARGUMENT, 'gold must be an integer from 5 to 9');
  });
});

describe('takeSubmitSlot', () => {
  const read = (nk: FakeNakama) => nk.storage.get(RATE_LIMIT_COLLECTION + '/' + RATE_LIMIT_KEY + '/u1');

  it('creates a system-only slot on the first submit', () => {
    const nk = setup();
    takeSubmitSlot(nk.asNk(), 'u1', 1000, config);
    expect(read(nk)).toEqual(expect.objectContaining({ value: { last_ms: 1000 }, permissionRead: 0, permissionWrite: 0 }));
  });

  it('allows a submit exactly min_interval_ms later', () => {
    const nk = setup();
    takeSubmitSlot(nk.asNk(), 'u1', 1000, config);
    expect(() => takeSubmitSlot(nk.asNk(), 'u1', 2000, config)).not.toThrow();
    expect(read(nk)!.value).toEqual({ last_ms: 2000 });
  });

  it.each([0, 1, 999])('rejects a submit %pms later', (delta) => {
    const nk = setup();
    takeSubmitSlot(nk.asNk(), 'u1', 1000, config);
    expectRpcError(() => takeSubmitSlot(nk.asNk(), 'u1', 1000 + delta, config), Code.RESOURCE_EXHAUSTED, 'wait before submitting again');
    expect(read(nk)!.value).toEqual({ last_ms: 1000 });
  });

  it('allows a submit when the clock moved back, and records the new time', () => {
    const nk = setup();
    takeSubmitSlot(nk.asNk(), 'u1', 5000, config);
    expect(() => takeSubmitSlot(nk.asNk(), 'u1', 4000, config)).not.toThrow();
    expect(read(nk)!.value).toEqual({ last_ms: 4000 });
  });

  it('allows a submit when the stored value is corrupt', () => {
    const nk = setup();
    nk.storageWrite([{ collection: RATE_LIMIT_COLLECTION, key: RATE_LIMIT_KEY, userId: 'u1', value: { last_ms: 'x' } }]);
    expect(() => takeSubmitSlot(nk.asNk(), 'u1', 1000, config)).not.toThrow();
  });

  it('keeps players independent', () => {
    const nk = setup();
    takeSubmitSlot(nk.asNk(), 'u1', 1000, config);
    expect(() => takeSubmitSlot(nk.asNk(), 'u2', 1000, config)).not.toThrow();
  });

  it('with interval 0, always allows', () => {
    const nk = setup();
    const zero = { ...config, submit: { ...config.submit, min_interval_ms: 0 } };
    takeSubmitSlot(nk.asNk(), 'u1', 1000, zero);
    expect(() => takeSubmitSlot(nk.asNk(), 'u1', 1000, zero)).not.toThrow();
  });

  it('with interval 0, never touches the slot, so concurrent submits cannot refuse each other', () => {
    const nk = setup();
    const zero = { ...config, submit: { ...config.submit, min_interval_ms: 0 } };
    takeSubmitSlot(nk.asNk(), 'u1', 1000, config); // a slot left from an earlier config
    const before = nk.storage.get(RATE_LIMIT_COLLECTION + '/' + RATE_LIMIT_KEY + '/u1');
    nk.storageWriteError = new Error('version check failed'); // what a racing submit would cause
    nk.calls = [];
    expect(() => takeSubmitSlot(nk.asNk(), 'u1', 1000, zero)).not.toThrow();
    expect(nk.calls).toEqual([]);
    expect(nk.storage.get(RATE_LIMIT_COLLECTION + '/' + RATE_LIMIT_KEY + '/u1')).toBe(before);
  });

  it('with interval 0, a whole submit makes no rate-limit storage calls', () => {
    const nk = setup();
    const spy = jest.spyOn(configModule, 'getConfig').mockReturnValue({ ...config, submit: { ...config.submit, min_interval_ms: 0 } });
    try {
      nk.calls = [];
      expect(submit(nk, player('a'), 10).score).toBe(10);
      expect(submit(nk, player('a'), 10).score).toBe(20);
      expect(nk.calls).toEqual(['leaderboardRecordWrite', 'leaderboardRecordWrite']);
    } finally {
      spy.mockRestore();
    }
    // Back to the default 1,000 ms: the next submit at once is refused.
    submit(nk, player('b'), 10);
    expectRpcError(() => submit(nk, player('b'), 10), Code.RESOURCE_EXHAUSTED);
  });

  it('with interval 1, still refuses a second submit in the same millisecond', () => {
    const nk = setup();
    const one = { ...config, submit: { ...config.submit, min_interval_ms: 1 } };
    takeSubmitSlot(nk.asNk(), 'u1', 1000, one);
    expectRpcError(() => takeSubmitSlot(nk.asNk(), 'u1', 1000, one), Code.RESOURCE_EXHAUSTED);
    expect(() => takeSubmitSlot(nk.asNk(), 'u1', 1001, one)).not.toThrow();
  });

  it('rejects when a concurrent first submit created the slot first', () => {
    const nk = setup();
    const realRead = nk.storageRead.bind(nk);
    nk.storageRead = (reqs) => {
      const out = realRead(reqs); // sees nothing
      nk.storage.set(RATE_LIMIT_COLLECTION + '/' + RATE_LIMIT_KEY + '/u1', { value: { last_ms: 1 }, version: 'other', permissionRead: 0, permissionWrite: 0 });
      return out;
    };
    expectRpcError(() => takeSubmitSlot(nk.asNk(), 'u1', 1000, config), Code.RESOURCE_EXHAUSTED);
  });

  it('rejects when a concurrent submit updated the slot between read and write', () => {
    const nk = setup();
    takeSubmitSlot(nk.asNk(), 'u1', 1000, config);
    const realRead = nk.storageRead.bind(nk);
    nk.storageRead = (reqs) => {
      const out = realRead(reqs);
      nk.storage.get(RATE_LIMIT_COLLECTION + '/' + RATE_LIMIT_KEY + '/u1')!.version = 'changed';
      return out;
    };
    expectRpcError(() => takeSubmitSlot(nk.asNk(), 'u1', 5000, config), Code.RESOURCE_EXHAUSTED);
  });

  it('rethrows other storage errors unchanged', () => {
    const nk = setup();
    const err = new Error('failed to write storage objects: Storage write rejected - permission denied.');
    nk.storageWriteError = err;
    let thrown: unknown;
    try { takeSubmitSlot(nk.asNk(), 'u1', 1000, config); } catch (e) { thrown = e; }
    expect(thrown).toBe(err);
  });
});

describe('seasonSubmitRpc', () => {
  it('adds gold and returns score, rank, season and end time', () => {
    const nk = setup();
    expect(submit(nk, player('a'), 10)).toEqual({ score: 10, rank: 1, season_id: WEEKLY, ends_at: nk.periodEnd });
  });

  it('accumulates gold across submits in a period', () => {
    const nk = setup();
    submit(nk, player('a'), 10);
    now += 1000;
    expect(submit(nk, player('a'), 15).score).toBe(25);
  });

  it('ranks players and passes the username', () => {
    const nk = setup();
    submit(nk, player('a'), 10);
    expect(submit(nk, player('b'), 5)).toEqual(expect.objectContaining({ score: 5, rank: 2 }));
    expect(nk.boards.get(WEEKLY)!.records.get('b')!.username).toBe('name-b');
  });

  it('accepts the boundaries 1 and 50', () => {
    const nk = setup();
    expect(submit(nk, player('a'), 1).score).toBe(1);
    expect(submit(nk, player('b'), 50).score).toBe(50);
  });

  it('uses the test leaderboard in dev mode', () => {
    const nk = setup();
    expect(submit(nk, player('a', { env: { DEV_MODE: 'true' } }), 3).season_id).toBe(TEST);
    expect(nk.boards.get(TEST)!.records.get('a')!.score).toBe(3);
    expect(nk.boards.get(WEEKLY)!.records.size).toBe(0);
  });

  it('returns rank null while ranks are warming up', () => {
    const nk = setup();
    nk.ranksWarm = false;
    expect(submit(nk, player('a'), 10).rank).toBeNull();
  });

  it('rejects server calls without touching storage', () => {
    const nk = setup();
    const ctx = makeCtx();
    delete (ctx as { userId?: string }).userId;
    nk.calls = [];
    expectRpcError(() => seasonSubmitRpc(ctx, makeLogger(), nk.asNk(), '{"gold":5}'), Code.PERMISSION_DENIED);
    expect(nk.calls).toEqual([]);
  });

  it('rejects unknown fields', () => {
    const nk = setup();
    expectRpcError(() => seasonSubmitRpc(player('a'), makeLogger(), nk.asNk(), '{"gold":5,"bonus":1}'), Code.INVALID_ARGUMENT, 'unknown field: bonus');
  });

  it('rejects an empty payload', () => {
    const nk = setup();
    expectRpcError(() => seasonSubmitRpc(player('a'), makeLogger(), nk.asNk(), ''), Code.INVALID_ARGUMENT, GOLD_MESSAGE);
  });

  it('invalid gold leaves the score unchanged and does not use the rate-limit slot', () => {
    const nk = setup();
    submit(nk, player('a'), 10);
    now += 1000;
    expectRpcError(() => submit(nk, player('a'), 51), Code.INVALID_ARGUMENT, GOLD_MESSAGE);
    expect(nk.boards.get(WEEKLY)!.records.get('a')!.score).toBe(10);
    expect(submit(nk, player('a'), 5).score).toBe(15);
  });

  it('invalid gold right after a valid submit is invalid argument, not rate limited', () => {
    const nk = setup();
    submit(nk, player('a'), 10);
    expectRpcError(() => submit(nk, player('a'), 0), Code.INVALID_ARGUMENT);
  });

  it('a rate-limited submit leaves the score unchanged', () => {
    const nk = setup();
    submit(nk, player('a'), 10);
    now += 500;
    expectRpcError(() => submit(nk, player('a'), 10), Code.RESOURCE_EXHAUSTED);
    expect(nk.boards.get(WEEKLY)!.records.get('a')!.score).toBe(10);
  });

  it('does not write the score when the slot write fails', () => {
    const nk = setup();
    nk.storageWriteError = new Error('db down');
    expect(() => submit(nk, player('a'), 10)).toThrow('db down');
    expect(nk.boards.get(WEEKLY)!.records.size).toBe(0);
  });
});

describe('seasonInfoRpc', () => {
  it('describes an empty season', () => {
    const nk = setup();
    expect(info(nk, player('a'))).toEqual({
      season_id: WEEKLY, starts_at: nk.periodStart, ends_at: nk.periodEnd, server_time: 1765900000,
      me: null, top: [], pending_rewards: [],
    });
  });

  it('accepts an empty object payload', () => {
    expect(info(setup(), player('a'), '{}').me).toBeNull();
  });

  it('shows the caller and the top list', () => {
    const nk = setup();
    submit(nk, player('a'), 10);
    submit(nk, player('b'), 5);
    const out = info(nk, player('a'));
    expect(out.me).toEqual({ rank: 1, score: 10 });
    expect(out.top).toEqual([
      { rank: 1, user_id: 'a', username: 'name-a', score: 10 },
      { rank: 2, user_id: 'b', username: 'name-b', score: 5 },
    ]);
  });

  it('caps the list at top_count and still shows a caller ranked 21st', () => {
    const nk = setup();
    for (let i = 0; i < 21; i++) {
      const id = 'p' + String(i).padStart(2, '0');
      submit(nk, player(id), 50 - i);
    }
    const out = info(nk, player('p20'));
    expect(out.top).toHaveLength(20);
    expect(out.top[19].rank).toBe(20);
    expect(out.me).toEqual({ rank: 21, score: 30 });
    expect(out.top.some((t: { user_id: string }) => t.user_id === 'p20')).toBe(false);
  });

  it('orders ties like Nakama (owner id descending)', () => {
    const nk = setup();
    submit(nk, player('aaa'), 7);
    submit(nk, player('zzz'), 7);
    const out = info(nk, player('aaa'));
    expect(out.top.map((t: { user_id: string }) => t.user_id)).toEqual(['zzz', 'aaa']);
    expect(out.me.rank).toBe(2);
  });

  it('shows null ranks while ranks are warming up', () => {
    const nk = setup();
    submit(nk, player('a'), 10);
    nk.ranksWarm = false;
    const out = info(nk, player('a'));
    expect(out.me).toEqual({ rank: null, score: 10 });
    expect(out.top[0].rank).toBeNull();
  });

  it('uses the test leaderboard in dev mode', () => {
    const nk = setup();
    submit(nk, player('a'), 10);
    const out = info(nk, player('a', { env: { DEV_MODE: 'true' } }));
    expect(out.season_id).toBe(TEST);
    expect(out.me).toBeNull();
  });

  it('returns starts_at null when Nakama omits prevReset', () => {
    const nk = setup();
    nk.boards.get(WEEKLY)!.prevReset = 0;
    expect(info(nk, player('a')).starts_at).toBeNull();
  });

  it('fails with internal error when nextReset is missing', () => {
    const nk = setup();
    nk.boards.get(WEEKLY)!.nextReset = 0;
    expectRpcError(() => info(nk, player('a')), Code.INTERNAL, 'season has no end time');
  });

  it.each([
    ['empty', () => []],
    ['null', () => null],
  ])('fails with internal error when the leaderboard is missing (%s)', (_l, result) => {
    const nk = setup();
    nk.leaderboardsGetId = result as never;
    expectRpcError(() => info(nk, player('a')), Code.INTERNAL, 'season leaderboard missing');
  });

  it('copes with a list result that has no records arrays', () => {
    const nk = setup();
    nk.leaderboardRecordsList = () => ({}) as nkruntime.LeaderboardRecordList;
    const out = info(nk, player('a'));
    expect(out.top).toEqual([]);
    expect(out.me).toBeNull();
  });

  it('rejects server calls', () => {
    const ctx = makeCtx();
    delete (ctx as { userId?: string }).userId;
    expectRpcError(() => info(setup(), ctx), Code.PERMISSION_DENIED);
  });

  it.each([
    ['any field', '{"season":"x"}', 'unknown field: season'],
    ['invalid JSON', '{', 'payload must be valid JSON'],
    ['an array', '[]', 'payload must be a JSON object'],
  ])('rejects %s', (_l, payload, message) => {
    expectRpcError(() => info(setup(), player('a'), payload), Code.INVALID_ARGUMENT, message);
  });
});
