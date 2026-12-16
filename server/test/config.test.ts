import { activeSeason, getConfig, KitConfig, validateConfig } from '../src/config';

const shipped = (): KitConfig => JSON.parse(JSON.stringify(getConfig()));

function mutate(fn: (c: any) => void): unknown {
  const c = shipped() as any;
  fn(c);
  return c;
}

describe('validateConfig', () => {
  it('accepts the shipped config with the documented defaults', () => {
    expect(getConfig()).toEqual({
      season: { leaderboard_id: 'gold_season_v1', reset_cron: '0 0 * * 1', test_leaderboard_id: 'gold_season_test_v1', test_reset_cron: '* * * * *' },
      submit: { min_gold: 1, max_gold: 50, min_interval_ms: 1000 },
      info: { top_count: 20 },
    });
  });

  it('drops unknown keys', () => {
    expect(validateConfig(mutate((c) => { c.extra = 1; c.season.extra = 2; }))).toEqual(getConfig());
  });

  it.each([
    ['min_gold equal to max_gold', (c: any) => { c.submit.min_gold = 7; c.submit.max_gold = 7; }],
    ['interval 0', (c: any) => { c.submit.min_interval_ms = 0; }],
    ['interval 60000', (c: any) => { c.submit.min_interval_ms = 60000; }],
    ['top_count 1', (c: any) => { c.info.top_count = 1; }],
    ['top_count 100', (c: any) => { c.info.top_count = 100; }],
    ['max_gold 1000000', (c: any) => { c.submit.max_gold = 1000000; }],
    ['64-char id', (c: any) => { c.season.leaderboard_id = 'a'.repeat(64); }],
  ])('accepts boundary: %s', (_l, fn) => {
    expect(() => validateConfig(mutate(fn))).not.toThrow();
  });

  it.each([
    ['root null', () => null, /root must be an object/],
    ['root array', () => [], /root must be an object/],
    ['missing season', (c: any) => { delete c.season; }, /season must be an object/],
    ['submit is array', (c: any) => { c.submit = []; }, /submit must be an object/],
    ['info null', (c: any) => { c.info = null; }, /info must be an object/],
    ['uppercase id', (c: any) => { c.season.leaderboard_id = 'Gold'; }, /season.leaderboard_id must match/],
    ['empty id', (c: any) => { c.season.test_leaderboard_id = ''; }, /season.test_leaderboard_id must match/],
    ['65-char id', (c: any) => { c.season.leaderboard_id = 'a'.repeat(65); }, /season.leaderboard_id/],
    ['id with dash', (c: any) => { c.season.leaderboard_id = 'gold-season'; }, /season.leaderboard_id/],
    ['numeric id', (c: any) => { c.season.leaderboard_id = 5; }, /season.leaderboard_id/],
    ['same ids', (c: any) => { c.season.test_leaderboard_id = c.season.leaderboard_id; }, /must differ/],
    ['4-field cron', (c: any) => { c.season.reset_cron = '0 0 * *'; }, /season.reset_cron must be a 5-field/],
    ['6-field cron', (c: any) => { c.season.test_reset_cron = '0 * * * * *'; }, /season.test_reset_cron/],
    ['cron not a string', (c: any) => { c.season.reset_cron = null; }, /season.reset_cron/],
    ['min_gold 0', (c: any) => { c.submit.min_gold = 0; }, /submit.min_gold must be an integer from 1 to 1000000/],
    ['max_gold too big', (c: any) => { c.submit.max_gold = 1000001; }, /submit.max_gold/],
    ['max_gold fraction', (c: any) => { c.submit.max_gold = 2.5; }, /submit.max_gold/],
    ['max_gold string', (c: any) => { c.submit.max_gold = '50'; }, /submit.max_gold/],
    ['min above max', (c: any) => { c.submit.min_gold = 51; }, /min_gold must not exceed/],
    ['negative interval', (c: any) => { c.submit.min_interval_ms = -1; }, /min_interval_ms/],
    ['interval too big', (c: any) => { c.submit.min_interval_ms = 60001; }, /min_interval_ms/],
    ['top_count 0', (c: any) => { c.info.top_count = 0; }, /info.top_count/],
    ['top_count 101', (c: any) => { c.info.top_count = 101; }, /info.top_count/],
  ])('rejects %s', (_l, fn, message) => {
    const input = typeof fn === 'function' && fn.length === 0 ? (fn as () => unknown)() : mutate(fn as (c: any) => void);
    expect(() => validateConfig(input)).toThrow(message as RegExp);
  });

  it('throws a real Error (stops Nakama at startup)', () => {
    expect(() => validateConfig(null)).toThrow(Error);
  });
});

describe('activeSeason', () => {
  const config = getConfig();
  it('uses the weekly leaderboard normally', () => {
    expect(activeSeason({}, config)).toEqual({ id: 'gold_season_v1', cron: '0 0 * * 1' });
  });
  it('uses the per-minute test leaderboard in dev mode', () => {
    expect(activeSeason({ DEV_MODE: 'true' }, config)).toEqual({ id: 'gold_season_test_v1', cron: '* * * * *' });
  });
  it('uses the weekly leaderboard when env is missing', () => {
    expect(activeSeason(undefined, config).id).toBe('gold_season_v1');
  });
});
