import rawConfig from '../config/seasons.json';
import { isDevMode } from './env';

// Season settings are compiled into the bundle from config/seasons.json. Changing them
// needs a rebuild and restart. Changing a leaderboard's cron needs a new leaderboard id,
// because Nakama never updates an existing leaderboard (see leaderboard.ts).

export interface KitConfig {
  season: {
    leaderboard_id: string;
    reset_cron: string;
    test_leaderboard_id: string;
    test_reset_cron: string;
  };
  submit: { min_gold: number; max_gold: number; min_interval_ms: number };
  info: { top_count: number };
  rewards: {
    currency: string;
    tiers: RewardTier[];
    participation_gold: number;
    notification_code: number;
  };
  // Separate from rewards.currency on purpose, so daily rewards can pay another currency.
  daily: { currency: string; rewards: number[] };
}

export interface RewardTier {
  max_rank: number;
  gold: number;
}

export interface ActiveSeason {
  id: string;
  cron: string;
}

const ID_PATTERN = /^[a-z0-9_]{1,64}$/;
const CRON_PATTERN = /^\S+( \S+){4}$/;
const CURRENCY_PATTERN = /^[a-z0-9_]{1,32}$/;
const MAX_GOLD_LIMIT = 1000000;
const MAX_TIERS = 20;
const MAX_DAILY_DAYS = 30;

function fail(message: string): never {
  throw new Error('invalid config/seasons.json: ' + message);
}

function section(raw: unknown, name: string): { [key: string]: unknown } {
  const value = (raw as { [key: string]: unknown })[name];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail(name + ' must be an object');
  }
  return value as { [key: string]: unknown };
}

function requireId(obj: { [key: string]: unknown }, path: string, key: string): string {
  const value = obj[key];
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    fail(path + '.' + key + ' must match ' + ID_PATTERN.source);
  }
  return value as string;
}

function requireCron(obj: { [key: string]: unknown }, path: string, key: string): string {
  const value = obj[key];
  if (typeof value !== 'string' || !CRON_PATTERN.test(value)) {
    fail(path + '.' + key + ' must be a 5-field cron expression');
  }
  return value as string;
}

function requireInt(obj: { [key: string]: unknown }, path: string, key: string, min: number, max: number): number {
  const value = obj[key];
  if (typeof value !== 'number' || value % 1 !== 0 || value < min || value > max) {
    fail(path + '.' + key + ' must be an integer from ' + min + ' to ' + max);
  }
  return value as number;
}

function requireCurrency(obj: { [key: string]: unknown }, path: string): string {
  const value = obj.currency;
  if (typeof value !== 'string' || !CURRENCY_PATTERN.test(value)) {
    fail(path + '.currency must match ' + CURRENCY_PATTERN.source);
  }
  return value as string;
}

// Daily rewards: 1 to 30 days, each an integer gold amount. The streak length is the count.
function requireDailyRewards(daily: { [key: string]: unknown }): number[] {
  const raw = daily.rewards;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_DAILY_DAYS) {
    fail('daily.rewards must be a list of 1 to ' + MAX_DAILY_DAYS + ' amounts');
  }
  const list = raw as unknown[];
  const out: number[] = [];
  for (let i = 0; i < list.length; i++) {
    const value = list[i];
    if (typeof value !== 'number' || value % 1 !== 0 || value < 1 || value > MAX_GOLD_LIMIT) {
      fail('daily.rewards[' + i + '] must be an integer from 1 to ' + MAX_GOLD_LIMIT);
    }
    out.push(value as number);
  }
  return out;
}

// Tiers: 1 to 20, max_rank strictly increasing from 1, gold never increasing down the list.
function requireTiers(rewards: { [key: string]: unknown }): RewardTier[] {
  const raw = rewards.tiers;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_TIERS) {
    fail('rewards.tiers must be a list of 1 to ' + MAX_TIERS + ' tiers');
  }
  const tiers: RewardTier[] = [];
  const list = raw as unknown[];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      fail('rewards.tiers[' + i + '] must be an object');
    }
    const path = 'rewards.tiers[' + i + ']';
    const tier = {
      max_rank: requireInt(item as { [key: string]: unknown }, path, 'max_rank', 1, 1000000),
      gold: requireInt(item as { [key: string]: unknown }, path, 'gold', 1, MAX_GOLD_LIMIT),
    };
    if (i === 0 && tier.max_rank !== 1) {
      fail('rewards.tiers[0].max_rank must be 1');
    }
    if (i > 0 && tier.max_rank <= tiers[i - 1].max_rank) {
      fail(path + '.max_rank must be greater than the previous tier\'s');
    }
    if (i > 0 && tier.gold > tiers[i - 1].gold) {
      fail(path + '.gold must not exceed the previous tier\'s');
    }
    tiers.push(tier);
  }
  return tiers;
}

// Throws an Error (not an RPC error): a bad config must stop Nakama at startup.
export function validateConfig(raw: unknown): KitConfig {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('root must be an object');
  }
  const season = section(raw, 'season');
  const submit = section(raw, 'submit');
  const info = section(raw, 'info');
  const rewards = section(raw, 'rewards');
  const daily = section(raw, 'daily');

  const config: KitConfig = {
    season: {
      leaderboard_id: requireId(season, 'season', 'leaderboard_id'),
      reset_cron: requireCron(season, 'season', 'reset_cron'),
      test_leaderboard_id: requireId(season, 'season', 'test_leaderboard_id'),
      test_reset_cron: requireCron(season, 'season', 'test_reset_cron'),
    },
    submit: {
      min_gold: requireInt(submit, 'submit', 'min_gold', 1, MAX_GOLD_LIMIT),
      max_gold: requireInt(submit, 'submit', 'max_gold', 1, MAX_GOLD_LIMIT),
      min_interval_ms: requireInt(submit, 'submit', 'min_interval_ms', 0, 60000),
    },
    info: { top_count: requireInt(info, 'info', 'top_count', 1, 100) },
    rewards: {
      currency: requireCurrency(rewards, 'rewards'),
      tiers: requireTiers(rewards),
      participation_gold: requireInt(rewards, 'rewards', 'participation_gold', 0, MAX_GOLD_LIMIT),
      notification_code: requireInt(rewards, 'rewards', 'notification_code', 1, 10000),
    },
    daily: { currency: requireCurrency(daily, 'daily'), rewards: requireDailyRewards(daily) },
  };
  if (config.season.leaderboard_id === config.season.test_leaderboard_id) {
    fail('season.leaderboard_id and season.test_leaderboard_id must differ');
  }
  if (config.submit.min_gold > config.submit.max_gold) {
    fail('submit.min_gold must not exceed submit.max_gold');
  }
  return config;
}

// Validated on every call rather than cached: Nakama runs RPCs in pooled VMs that share
// no state with InitModule, and validation is cheap.
export function getConfig(): KitConfig {
  return validateConfig(rawConfig);
}

export function activeSeason(env: { [key: string]: string } | null | undefined, config: KitConfig): ActiveSeason {
  return isDevMode(env)
    ? { id: config.season.test_leaderboard_id, cron: config.season.test_reset_cron }
    : { id: config.season.leaderboard_id, cron: config.season.reset_cron };
}
