import { getConfig } from '../src/config';
import {
  DAILY_COLLECTION, DAILY_STATE_KEY, DAY_MS, DEV_COLLECTION, DEV_OFFSET_KEY, Decision,
  dailyClaimRpc, dailyStatusRpc, dayNumber, devSetDayOffsetRpc, formatDay, nextClaim, offsetDays, parseDay, usableState,
} from '../src/daily';
import { Code } from '../src/errors';
import { FakeNakama } from './fakeNakama';
import { expectRpcError, makeCtx, makeLogger } from './helpers';

const DEV = { DEV_MODE: 'true' };
const DAY0 = Date.UTC(2026, 11, 16); // 2026-12-16T00:00:00Z
const D0 = DAY0 / DAY_MS;
const REWARDS = [10, 15, 20, 25, 30, 40, 100];

let now = DAY0 + 12 * 3600 * 1000;
beforeEach(() => {
  now = DAY0 + 12 * 3600 * 1000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => jest.restoreAllMocks());

const player = (env: Record<string, string> = {}, userId = 'u1') => makeCtx({ userId, env });
const server = (env: Record<string, string> = {}) => {
  const ctx = makeCtx({ env });
  delete (ctx as { userId?: string }).userId;
  return ctx;
};
const status = (nk: FakeNakama, env: Record<string, string> = {}, user = 'u1') => JSON.parse(dailyStatusRpc(player(env, user), makeLogger(), nk.asNk(), ''));
const claim = (nk: FakeNakama, env: Record<string, string> = {}, user = 'u1') => JSON.parse(dailyClaimRpc(player(env, user), makeLogger(), nk.asNk(), ''));
const setOffset = (nk: FakeNakama, input: unknown, env: Record<string, string> = DEV, user = 'u1') =>
  JSON.parse(devSetDayOffsetRpc(player(env, user), makeLogger(), nk.asNk(), JSON.stringify(input)));
const stateOf = (nk: FakeNakama, user = 'u1') => nk.storage.get(nk.sk(DAILY_COLLECTION, DAILY_STATE_KEY, user));
const putState = (nk: FakeNakama, value: unknown, user = 'u1') => nk.storageWrite([{ collection: DAILY_COLLECTION, key: DAILY_STATE_KEY, userId: user, value: value as object }]);
const sec = (ms: number) => Math.floor(ms / 1000);

describe('day helpers', () => {
  it('dayNumber is the UTC day, exact at midnight', () => {
    expect(dayNumber(DAY0 - 1)).toBe(D0 - 1);
    expect(dayNumber(DAY0)).toBe(D0);
    expect(dayNumber(DAY0 + DAY_MS - 1)).toBe(D0);
    expect(dayNumber(0)).toBe(0);
  });

  it.each([[D0, '2026-12-16'], [0, '1970-01-01'], [dayNumber(Date.UTC(2028, 1, 29)), '2028-02-29']])('formatDay(%p) = %p', (d, s) => expect(formatDay(d)).toBe(s));

  it.each(['2026-12-16', '2026-12-31', '2027-01-01', '2028-02-29', '1970-01-01'])('parseDay round-trips %s', (s) => expect(formatDay(parseDay(s)!)).toBe(s));

  it.each([
    ['2026-02-30'], ['2027-02-29'], ['2026-13-01'], ['2026-00-10'], ['2026-1-01'], ['26-12-16'], ['2026-12-16T00:00:00Z'],
    [' 2026-12-16'], [''], [20261216], [null], [undefined], [{}],
  ])('parseDay rejects %p', (v) => expect(parseDay(v)).toBeNull());
});

describe('usableState', () => {
  it('accepts a valid state', () => expect(usableState({ last_day: '2026-12-15', streak: 3 }, 7)).toEqual({ last: D0 - 1, streak: 3 }));
  it('clamps a streak above the configured length (config shrank)', () => expect(usableState({ last_day: '2026-12-15', streak: 6 }, 5)).toEqual({ last: D0 - 1, streak: 5 }));
  it.each([
    ['null', null], ['a string', 'x'], ['no day', { streak: 2 }], ['a bad day', { last_day: '2026-02-30', streak: 2 }],
    ['streak 0', { last_day: '2026-12-15', streak: 0 }], ['negative streak', { last_day: '2026-12-15', streak: -1 }],
    ['fractional streak', { last_day: '2026-12-15', streak: 1.5 }], ['string streak', { last_day: '2026-12-15', streak: '2' }],
  ])('is null for %s', (_l, v) => expect(usableState(v, 7)).toBeNull());
});

describe('nextClaim', () => {
  const d = (canClaim: boolean, claimedToday: boolean, streak: number, nextStreak: number, nextDay: number): Decision => ({ canClaim, claimedToday, streak, nextStreak, nextDay });
  it('first claim ever is streak 1', () => expect(nextClaim(null, D0, 7)).toEqual(d(true, false, 0, 1, D0)));
  it('same day is already claimed', () => expect(nextClaim({ last: D0, streak: 3 }, D0, 7)).toEqual(d(false, true, 3, 4, D0 + 1)));
  it('a later last day (clock moved back) is already claimed until the day after it', () => expect(nextClaim({ last: D0 + 2, streak: 3 }, D0, 7)).toEqual(d(false, true, 3, 4, D0 + 3)));
  it('the next day continues the streak', () => expect(nextClaim({ last: D0 - 1, streak: 3 }, D0, 7)).toEqual(d(true, false, 3, 4, D0)));
  it('day 7 wraps to day 1', () => expect(nextClaim({ last: D0 - 1, streak: 7 }, D0, 7)).toEqual(d(true, false, 7, 1, D0)));
  it('a missed day breaks the streak', () => expect(nextClaim({ last: D0 - 2, streak: 5 }, D0, 7)).toEqual(d(true, false, 0, 1, D0)));
  it('a 1-day schedule always pays day 1', () => expect(nextClaim({ last: D0 - 1, streak: 1 }, D0, 1).nextStreak).toBe(1));
  it('continues across a year end', () => expect(nextClaim({ last: parseDay('2026-12-31')!, streak: 2 }, parseDay('2027-01-01')!, 7).nextStreak).toBe(3));
});

describe('daily_claim', () => {
  it('first claim pays day 1 into the wallet, with ledger metadata and locked-down storage', () => {
    const nk = new FakeNakama();
    expect(claim(nk)).toEqual({ granted: 10, streak: 1, currency: 'gold', balance: 10, today: '2026-12-16', next_claim_at: sec(DAY0 + DAY_MS) });
    expect(nk.wallets.get('u1')).toEqual({ gold: 10 });
    expect(nk.ledger).toEqual([{ userId: 'u1', changeset: { gold: 10 }, metadata: { reason: 'daily_reward', day: '2026-12-16', streak: 1, offset_days: 0 } }]);
    expect(stateOf(nk)).toEqual(expect.objectContaining({ value: { last_day: '2026-12-16', streak: 1, claimed_at: sec(now), offset_days: 0 }, permissionRead: 1, permissionWrite: 0 }));
  });

  it('rejects a second claim the same day without paying', () => {
    const nk = new FakeNakama();
    claim(nk);
    now = DAY0 + DAY_MS - 1; // 23:59:59.999
    expectRpcError(() => claim(nk), Code.ALREADY_EXISTS, 'daily reward already claimed today');
    expect(nk.wallets.get('u1')).toEqual({ gold: 10 });
  });

  it('opens at exactly 00:00:00.000 UTC and pays day 2', () => {
    const nk = new FakeNakama();
    now = DAY0 + DAY_MS - 1;
    claim(nk);
    now = DAY0 + DAY_MS;
    expect(claim(nk)).toEqual(expect.objectContaining({ granted: 15, streak: 2, balance: 25, today: '2026-12-17' }));
  });

  it('pays the whole 7-day schedule, then day 8 starts over', () => {
    const nk = new FakeNakama();
    const paid: number[] = [];
    for (let i = 0; i < 8; i++) {
      now = DAY0 + i * DAY_MS + 1000;
      paid.push(claim(nk).granted);
    }
    expect(paid).toEqual([...REWARDS, 10]);
    expect(nk.wallets.get('u1')!.gold).toBe(250);
  });

  it('a missed day resets to day 1', () => {
    const nk = new FakeNakama();
    claim(nk);
    now += DAY_MS;
    claim(nk);
    now += 2 * DAY_MS;
    expect(claim(nk)).toEqual(expect.objectContaining({ granted: 10, streak: 1 }));
  });

  it('after the clock moves back, it does not pay again until the day after the last claim', () => {
    const nk = new FakeNakama();
    claim(nk);
    now -= DAY_MS;
    expectRpcError(() => claim(nk), Code.ALREADY_EXISTS);
    now += 2 * DAY_MS;
    expect(claim(nk).streak).toBe(2);
  });

  it('rejects a same-day claim after the streak length shrank', () => {
    const nk = new FakeNakama();
    putState(nk, { last_day: '2026-12-16', streak: 7 });
    const config = getConfig();
    const real = config.daily.rewards;
    jest.spyOn(require('../src/config'), 'getConfig').mockReturnValue({ ...config, daily: { ...config.daily, rewards: real.slice(0, 5) } });
    expectRpcError(() => claim(nk), Code.ALREADY_EXISTS);
    now += DAY_MS;
    expect(claim(nk)).toEqual(expect.objectContaining({ streak: 1, granted: 10 }));
  });

  it('treats an unusable state as no previous claim, logs it, and still version-checks', () => {
    const nk = new FakeNakama();
    putState(nk, { last_day: 'garbage', streak: 'x' });
    const logger = makeLogger();
    expect(JSON.parse(dailyClaimRpc(player(), logger, nk.asNk(), '')).streak).toBe(1);
    expect(logger.lines[0]).toMatch(/daily state for u1 is unusable/);
    expect(stateOf(nk)!.value.last_day).toBe('2026-12-16');
  });

  it('players are independent', () => {
    const nk = new FakeNakama();
    claim(nk, {}, 'u1');
    expect(claim(nk, {}, 'u2').granted).toBe(10);
  });

  it('a concurrent first claim (both read no state) pays once', () => {
    const nk = new FakeNakama();
    const realUpdate = nk.multiUpdate.bind(nk);
    let raced = false;
    nk.multiUpdate = (...args: Parameters<FakeNakama['multiUpdate']>) => {
      if (!raced) { raced = true; claim(nk); } // the other request commits first
      return realUpdate(...args);
    };
    expectRpcError(() => claim(nk), Code.ALREADY_EXISTS, 'daily reward already claimed today');
    expect(nk.wallets.get('u1')).toEqual({ gold: 10 });
    expect(nk.ledger).toHaveLength(1);
  });

  it('a concurrent claim with an existing state (stale version) pays once', () => {
    const nk = new FakeNakama();
    claim(nk);
    now += DAY_MS;
    const realUpdate = nk.multiUpdate.bind(nk);
    let raced = false;
    nk.multiUpdate = (...args: Parameters<FakeNakama['multiUpdate']>) => {
      if (!raced) { raced = true; claim(nk); }
      return realUpdate(...args);
    };
    expectRpcError(() => claim(nk), Code.ALREADY_EXISTS);
    expect(nk.wallets.get('u1')).toEqual({ gold: 25 });
  });

  it('rethrows an update failure when the state did not change (nothing paid)', () => {
    const nk = new FakeNakama();
    nk.multiUpdateError = new Error('db down');
    expect(() => claim(nk)).toThrow('db down');
    expect(nk.wallets.get('u1')).toBeUndefined();
    nk.multiUpdateError = null;
    claim(nk); // now a state exists: the unchanged-version path
    nk.multiUpdateError = new Error('db down');
    now += DAY_MS;
    expect(() => claim(nk)).toThrow('db down');
  });

  it('a deleted account fails with the storage error (internal)', () => {
    const nk = new FakeNakama();
    nk.deletedUsers.add('u1');
    expect(() => claim(nk)).toThrow(/foreign key/);
    expect(nk.wallets.get('u1')).toBeUndefined();
  });

  it('propagates a failure of the re-read after a failed update', () => {
    const nk = new FakeNakama();
    nk.multiUpdateError = new Error('db down');
    const realRead = nk.storageRead.bind(nk);
    let reads = 0;
    nk.storageRead = (r) => { if (++reads > 1) throw new Error('read failed'); return realRead(r); };
    expect(() => claim(nk)).toThrow('read failed');
  });

  it('returns a null balance when Nakama reports no wallet', () => {
    const nk = new FakeNakama();
    const real = nk.multiUpdate.bind(nk);
    nk.multiUpdate = (...args: Parameters<FakeNakama['multiUpdate']>) => ({ ...real(...args), walletUpdateAcks: [] });
    expect(claim(nk).balance).toBeNull();
  });

  it('pays in the configured daily currency', () => {
    const nk = new FakeNakama();
    const config = getConfig();
    jest.spyOn(require('../src/config'), 'getConfig').mockReturnValue({ ...config, daily: { ...config.daily, currency: 'gems' } });
    expect(claim(nk)).toEqual(expect.objectContaining({ currency: 'gems', balance: 10 }));
    expect(nk.wallets.get('u1')).toEqual({ gems: 10 });
  });
});

describe('daily_status', () => {
  const base = { currency: 'gold', rewards: REWARDS, offset_days: 0 };

  it('no claim yet', () => {
    expect(status(new FakeNakama())).toEqual({ ...base, can_claim: true, claimed_today: false, streak: 0, next_streak: 1, next_reward: 10, today: '2026-12-16', next_claim_at: sec(now), streak_expires_at: null, server_time: sec(now) });
  });

  it('claimed today: next claim tomorrow, streak expires at the start of the day after', () => {
    const nk = new FakeNakama();
    claim(nk);
    expect(status(nk)).toEqual(expect.objectContaining({ can_claim: false, claimed_today: true, streak: 1, next_streak: 2, next_reward: 15, next_claim_at: sec(DAY0 + DAY_MS), streak_expires_at: sec(DAY0 + 2 * DAY_MS) }));
  });

  it('claimed yesterday: can claim now, streak alive until tonight', () => {
    const nk = new FakeNakama();
    putState(nk, { last_day: '2026-12-15', streak: 6 });
    expect(status(nk)).toEqual(expect.objectContaining({ can_claim: true, claimed_today: false, streak: 6, next_streak: 7, next_reward: 100, next_claim_at: sec(now), streak_expires_at: sec(DAY0 + DAY_MS) }));
  });

  it('day 7 claimed yesterday: next is day 1', () => {
    const nk = new FakeNakama();
    putState(nk, { last_day: '2026-12-15', streak: 7 });
    expect(status(nk)).toEqual(expect.objectContaining({ streak: 7, next_streak: 1, next_reward: 10 }));
  });

  it('broken streak shows streak 0 and next day 1', () => {
    const nk = new FakeNakama();
    putState(nk, { last_day: '2026-12-10', streak: 4 });
    expect(status(nk)).toEqual(expect.objectContaining({ can_claim: true, streak: 0, next_streak: 1, streak_expires_at: null }));
  });

  it('clock moved back: cannot claim until the day after the last claim', () => {
    const nk = new FakeNakama();
    putState(nk, { last_day: '2026-12-18', streak: 2 });
    expect(status(nk)).toEqual(expect.objectContaining({ can_claim: false, claimed_today: true, next_claim_at: sec(DAY0 + 3 * DAY_MS) }));
  });

  it('is a pure read', () => {
    const nk = new FakeNakama();
    status(nk);
    expect(nk.calls.every((c) => c === 'storageRead')).toBe(true);
  });

  it('reports offset time for today but real time for timestamps', () => {
    const nk = new FakeNakama();
    setOffset(nk, { days: 3 });
    claim(nk, DEV);
    const s = status(nk, DEV);
    expect(s).toEqual(expect.objectContaining({ today: '2026-12-19', offset_days: 3, server_time: sec(now), next_claim_at: sec(DAY0 + DAY_MS) }));
  });
});

describe('dev day offset', () => {
  it('shifts the claim day for the caller only', () => {
    const nk = new FakeNakama();
    claim(nk, DEV);
    expect(setOffset(nk, { days: 1 })).toEqual({ days: 1, today: '2026-12-17', reset_state: false });
    expect(claim(nk, DEV)).toEqual(expect.objectContaining({ granted: 15, streak: 2, today: '2026-12-17' }));
    expect(stateOf(nk)!.value.offset_days).toBe(1);
    expect(nk.ledger[1].metadata).toEqual(expect.objectContaining({ day: '2026-12-17', offset_days: 1 }));
    expect(claim(nk, DEV, 'u2').today).toBe('2026-12-16');
  });

  it('runs the T9 sequence', () => {
    const nk = new FakeNakama();
    const seq: Array<[number, number | null, number | null]> = [[0, 10, 1], [0, null, null], [1, 15, 2], [4, 10, 1], [5, 15, 2], [6, 20, 3], [7, 25, 4], [8, 30, 5], [9, 40, 6], [10, 100, 7], [11, 10, 1]];
    for (const [days, gold, streak] of seq) {
      setOffset(nk, { days });
      if (gold === null) {
        expectRpcError(() => claim(nk, DEV), Code.ALREADY_EXISTS);
      } else {
        expect([days, claim(nk, DEV)]).toEqual([days, expect.objectContaining({ granted: gold, streak })]);
      }
    }
    setOffset(nk, { days: 3 });
    expectRpcError(() => claim(nk, DEV), Code.ALREADY_EXISTS); // lower offset: already claimed
  });

  it('is stored locked down, and is absolute (not added)', () => {
    const nk = new FakeNakama();
    setOffset(nk, { days: 5 });
    setOffset(nk, { days: 5 });
    expect(nk.storage.get(nk.sk(DEV_COLLECTION, DEV_OFFSET_KEY, 'u1'))).toEqual(expect.objectContaining({ value: { days: 5 }, permissionRead: 0, permissionWrite: 0 }));
    expect(offsetDays(nk.asNk(), 'u1', DEV)).toBe(5);
  });

  it('reset_state deletes the daily state', () => {
    const nk = new FakeNakama();
    claim(nk, DEV);
    expect(setOffset(nk, { days: 0, reset_state: true }).reset_state).toBe(true);
    expect(stateOf(nk)).toBeUndefined();
    expect(claim(nk, DEV).granted).toBe(10);
  });

  it('a leftover offset is ignored outside dev mode', () => {
    const nk = new FakeNakama();
    setOffset(nk, { days: 30 });
    expect(offsetDays(nk.asNk(), 'u1', {})).toBe(0);
    expect(claim(nk).today).toBe('2026-12-16');
  });

  it('an invalid stored offset counts as 0', () => {
    const nk = new FakeNakama();
    nk.storageWrite([{ collection: DEV_COLLECTION, key: DEV_OFFSET_KEY, userId: 'u1', value: { days: 9999 } }]);
    expect(offsetDays(nk.asNk(), 'u1', DEV)).toBe(0);
    nk.storageWrite([{ collection: DEV_COLLECTION, key: DEV_OFFSET_KEY, userId: 'u1', value: {} }]);
    expect(offsetDays(nk.asNk(), 'u1', DEV)).toBe(0);
  });

  it('accepts the range ends', () => {
    const nk = new FakeNakama();
    expect(setOffset(nk, { days: -31 }).today).toBe('2026-11-15');
    expect(setOffset(nk, { days: 400 }).days).toBe(400);
  });

  it('rejects outside dev mode before looking at the input', () => {
    expectRpcError(() => devSetDayOffsetRpc(player({}), makeLogger(), new FakeNakama().asNk(), 'not json'), Code.PERMISSION_DENIED, 'dev mode is off');
    expectRpcError(() => devSetDayOffsetRpc(server({}), makeLogger(), new FakeNakama().asNk(), ''), Code.PERMISSION_DENIED, 'dev mode is off');
  });

  it('rejects server calls in dev mode', () => {
    expectRpcError(() => devSetDayOffsetRpc(server(DEV), makeLogger(), new FakeNakama().asNk(), '{"days":1}'), Code.PERMISSION_DENIED, 'a player session is required');
  });

  it.each([
    ['missing days', {}, /days must be an integer from -31 to 400/],
    ['a string', { days: '1' }, /days must be/],
    ['a fraction', { days: 1.5 }, /days must be/],
    ['too low', { days: -32 }, /days must be/],
    ['too high', { days: 401 }, /days must be/],
    ['null', { days: null }, /days must be/],
    ['a bad reset_state', { days: 1, reset_state: 'yes' }, 'reset_state must be true or false'],
    ['an unknown field', { days: 1, extra: 1 }, 'unknown field: extra'],
  ])('rejects %s', (_l, input, message) => {
    expectRpcError(() => setOffset(new FakeNakama(), input), Code.INVALID_ARGUMENT, message as string | RegExp);
  });

  it.each([['null', 'null'], ['an array', '[1]'], ['a number', '5']])('rejects a payload that is %s', (_l, payload) => {
    expectRpcError(() => devSetDayOffsetRpc(player(DEV), makeLogger(), new FakeNakama().asNk(), payload), Code.INVALID_ARGUMENT);
  });
});

describe('player-only and input checks', () => {
  it.each([['daily_status', dailyStatusRpc], ['daily_claim', dailyClaimRpc]])('%s rejects server calls', (_n, fn) => {
    expectRpcError(() => fn(server(), makeLogger(), new FakeNakama().asNk(), ''), Code.PERMISSION_DENIED, 'a player session is required');
  });

  it.each([['daily_status', dailyStatusRpc], ['daily_claim', dailyClaimRpc]])('%s rejects unknown fields and non-object payloads', (_n, fn) => {
    expectRpcError(() => fn(player(), makeLogger(), new FakeNakama().asNk(), '{"gold":999}'), Code.INVALID_ARGUMENT, 'unknown field: gold');
    expectRpcError(() => fn(player(), makeLogger(), new FakeNakama().asNk(), '[]'), Code.INVALID_ARGUMENT);
  });

  it.each([['daily_status', dailyStatusRpc], ['daily_claim', dailyClaimRpc]])('%s accepts {} as no input', (_n, fn) => {
    expect(() => fn(player(), makeLogger(), new FakeNakama().asNk(), '{}')).not.toThrow();
  });
});
