import { requireUserId } from './auth';
import { getConfig, KitConfig } from './config';
import { isDevMode } from './env';
import { Code, rpcError } from './errors';
import { allowKeys, parseObjectPayload } from './payload';

// Daily login reward with a streak. See docs/design/m4-daily-rewards.md.

export const DAILY_COLLECTION = 'daily';
export const DAILY_STATE_KEY = 'state';
export const DEV_COLLECTION = 'daily_dev';
export const DEV_OFFSET_KEY = 'offset';
export const DAY_MS = 86400000;
export const MIN_OFFSET_DAYS = -31;
export const MAX_OFFSET_DAYS = 400;
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

// UTC day number (days since 1970-01-01).
export function dayNumber(ms: number): number {
  return Math.floor(ms / DAY_MS);
}

export function formatDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().substring(0, 10);
}

// Strict "YYYY-MM-DD" to a day number; null for anything else (including 2026-02-30).
export function parseDay(value: unknown): number | null {
  if (typeof value !== 'string') {
    return null;
  }
  const m = DAY_PATTERN.exec(value);
  if (!m) {
    return null;
  }
  const day = dayNumber(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return formatDay(day) === value ? day : null;
}

export interface DailyState {
  last: number;
  streak: number;
}

// The usable part of a stored state. A streak above the configured length (the config
// shrank) is clamped, so the same-day check still holds. An unparseable day or a streak
// that is not an integer >= 1 means "no previous claim".
export function usableState(value: unknown, length: number): DailyState | null {
  if (value === null || typeof value !== 'object') {
    return null;
  }
  const v = value as { last_day?: unknown; streak?: unknown };
  const last = parseDay(v.last_day);
  const streak = v.streak;
  if (last === null || typeof streak !== 'number' || streak % 1 !== 0 || streak < 1) {
    return null;
  }
  return { last: last, streak: Math.min(streak, length) };
}

export interface Decision {
  canClaim: boolean;
  claimedToday: boolean;
  streak: number; // current live streak, 0 if none
  nextStreak: number; // streak day of the next claim
  nextDay: number; // day number when the next claim opens
}

export function nextClaim(state: DailyState | null, today: number, length: number): Decision {
  if (state && state.last >= today) {
    // Claimed today, or "in the future" (clock moved back or a lower dev offset): no claim
    // until the day after the last claim, so the clock can never pay twice.
    return { canClaim: false, claimedToday: true, streak: state.streak, nextStreak: (state.streak % length) + 1, nextDay: state.last + 1 };
  }
  if (state && state.last === today - 1) {
    return { canClaim: true, claimedToday: false, streak: state.streak, nextStreak: (state.streak % length) + 1, nextDay: today };
  }
  return { canClaim: true, claimedToday: false, streak: 0, nextStreak: 1, nextDay: today };
}

function readState(nk: nkruntime.Nakama, userId: string): nkruntime.StorageObject | null {
  const found = nk.storageRead([{ collection: DAILY_COLLECTION, key: DAILY_STATE_KEY, userId: userId }]);
  return found && found.length > 0 ? found[0] : null;
}

function validOffset(days: unknown): days is number {
  return typeof days === 'number' && days % 1 === 0 && days >= MIN_OFFSET_DAYS && days <= MAX_OFFSET_DAYS;
}

// The caller's dev day offset. Always 0 outside dev mode, whatever is stored.
export function offsetDays(nk: nkruntime.Nakama, userId: string, env: { [key: string]: string } | null | undefined): number {
  if (!isDevMode(env)) {
    return 0;
  }
  const found = nk.storageRead([{ collection: DEV_COLLECTION, key: DEV_OFFSET_KEY, userId: userId }]);
  const days = found && found.length > 0 && found[0].value ? found[0].value.days : 0;
  return validOffset(days) ? days : 0;
}

interface Clock {
  nowMs: number; // real server time
  offsetMs: number;
  offsetDays: number;
  today: number; // offset-adjusted day number
}

function clock(nk: nkruntime.Nakama, userId: string, env: { [key: string]: string } | null | undefined): Clock {
  const days = offsetDays(nk, userId, env);
  const nowMs = Date.now(); // read once, so a call never straddles midnight
  return { nowMs: nowMs, offsetMs: days * DAY_MS, offsetDays: days, today: dayNumber(nowMs + days * DAY_MS) };
}

// Start of an offset-adjusted day, in real unix seconds.
function realStart(day: number, c: Clock): number {
  return Math.floor((day * DAY_MS - c.offsetMs) / 1000);
}

function loadState(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string, length: number) {
  const obj = readState(nk, userId);
  const state = obj ? usableState(obj.value, length) : null;
  if (obj && !state) {
    logger.warn('daily state for %s is unusable, treating as no previous claim: %v', userId, JSON.stringify(obj.value));
  }
  return { obj: obj, state: state };
}

export function dailyStatusRpc(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  const userId = requireUserId(ctx);
  allowKeys(parseObjectPayload(payload), []);
  const config: KitConfig = getConfig();
  const rewards = config.daily.rewards;
  const c = clock(nk, userId, ctx.env);
  const loaded = loadState(nk, logger, userId, rewards.length);
  const d = nextClaim(loaded.state, c.today, rewards.length);
  const serverTime = Math.floor(c.nowMs / 1000);
  return JSON.stringify({
    can_claim: d.canClaim,
    claimed_today: d.claimedToday,
    streak: d.streak,
    next_streak: d.nextStreak,
    next_reward: rewards[d.nextStreak - 1],
    currency: config.daily.currency,
    today: formatDay(c.today),
    next_claim_at: d.canClaim ? serverTime : realStart(d.nextDay, c),
    // When the live streak breaks: the start of the second day after the last claim.
    streak_expires_at: d.streak > 0 && loaded.state ? realStart(loaded.state.last + 2, c) : null,
    server_time: serverTime,
    offset_days: c.offsetDays,
    rewards: rewards,
  });
}

// Pays today's daily reward once. Output: {granted, streak, currency, balance, today, next_claim_at}.
export function dailyClaimRpc(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  const userId = requireUserId(ctx);
  allowKeys(parseObjectPayload(payload), []);
  const config = getConfig();
  const rewards = config.daily.rewards;
  const currency = config.daily.currency;
  const c = clock(nk, userId, ctx.env);
  const loaded = loadState(nk, logger, userId, rewards.length);
  const d = nextClaim(loaded.state, c.today, rewards.length);
  if (!d.canClaim) {
    throw rpcError(Code.ALREADY_EXISTS, 'daily reward already claimed today');
  }
  const gold = rewards[d.nextStreak - 1];
  const day = formatDay(c.today);
  const changeset: { [currency: string]: number } = {};
  changeset[currency] = gold;
  let result: { walletUpdateAcks: nkruntime.WalletUpdateResult[] };
  try {
    // One transaction: the state write (version-checked; "*" = must not exist yet) and the
    // wallet change both happen or neither does.
    result = nk.multiUpdate(
      null,
      [
        {
          collection: DAILY_COLLECTION,
          key: DAILY_STATE_KEY,
          userId: userId,
          value: { last_day: day, streak: d.nextStreak, claimed_at: Math.floor(c.nowMs / 1000), offset_days: c.offsetDays },
          version: loaded.obj ? loaded.obj.version : '*',
          permissionRead: 1,
          permissionWrite: 0,
        },
      ],
      null,
      [{ userId: userId, changeset: changeset, metadata: { reason: 'daily_reward', day: day, streak: d.nextStreak, offset_days: c.offsetDays } }],
      true,
    );
  } catch (e) {
    // Only daily_claim writes this object, so a changed version means a concurrent claim won.
    const fresh = readState(nk, userId);
    if (fresh && (!loaded.obj || fresh.version !== loaded.obj.version)) {
      throw rpcError(Code.ALREADY_EXISTS, 'daily reward already claimed today');
    }
    throw e;
  }
  const ack = result && result.walletUpdateAcks && result.walletUpdateAcks[0];
  const balance = ack && ack.updated && typeof ack.updated[currency] === 'number' ? ack.updated[currency] : null;
  return JSON.stringify({ granted: gold, streak: d.nextStreak, currency: currency, balance: balance, today: day, next_claim_at: realStart(c.today + 1, c) });
}

// Dev only: shifts the caller's daily-reward date. Input {days, reset_state?}; days is
// absolute (not added), so retries are safe. reset_state deletes the caller's daily state.
export function devSetDayOffsetRpc(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  // Checked first, so production always answers the same way whatever the input.
  if (!isDevMode(ctx.env)) {
    throw rpcError(Code.PERMISSION_DENIED, 'dev mode is off');
  }
  const userId = requireUserId(ctx);
  const input = parseObjectPayload(payload);
  allowKeys(input, ['days', 'reset_state']);
  const days = input.days;
  if (!validOffset(days)) {
    throw rpcError(Code.INVALID_ARGUMENT, 'days must be an integer from ' + MIN_OFFSET_DAYS + ' to ' + MAX_OFFSET_DAYS);
  }
  const reset = input.reset_state;
  if (reset !== undefined && typeof reset !== 'boolean') {
    throw rpcError(Code.INVALID_ARGUMENT, 'reset_state must be true or false');
  }
  nk.storageWrite([{ collection: DEV_COLLECTION, key: DEV_OFFSET_KEY, userId: userId, value: { days: days }, permissionRead: 0, permissionWrite: 0 }]);
  if (reset === true) {
    nk.storageDelete([{ collection: DAILY_COLLECTION, key: DAILY_STATE_KEY, userId: userId }]);
  }
  logger.debug('dev day offset for %s set to %d', userId, days);
  return JSON.stringify({ days: days, today: formatDay(dayNumber(Date.now() + days * DAY_MS)), reset_state: reset === true });
}
