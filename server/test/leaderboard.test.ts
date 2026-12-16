import { getConfig } from '../src/config';
import { ensureLeaderboards, kitSettings } from '../src/leaderboard';
import { FakeNakama } from './fakeNakama';
import { makeLogger } from './helpers';

const config = getConfig();
const DEV = { DEV_MODE: 'true' };

describe('ensureLeaderboards', () => {
  it('creates both leaderboards with the kit settings in dev mode', () => {
    const nk = new FakeNakama();
    const logger = makeLogger();
    ensureLeaderboards(nk.asNk(), logger, config, DEV);
    const weekly = nk.boards.get('gold_season_v1')!;
    expect(weekly).toEqual(expect.objectContaining({ authoritative: true, sortOrder: 'descending', operator: 'increment', cron: '0 0 * * 1', enableRank: true, metadata: { kit_settings: kitSettings('0 0 * * 1') } }));
    expect(nk.boards.get('gold_season_test_v1')!.cron).toBe('* * * * *');
    expect(logger.lines).toEqual(['leaderboard gold_season_v1 ready (reset 0 0 * * 1 UTC)', 'leaderboard gold_season_test_v1 ready (reset * * * * * UTC)']);
  });

  it('passes on a second run against matching boards', () => {
    const nk = new FakeNakama();
    ensureLeaderboards(nk.asNk(), makeLogger(), config, DEV);
    expect(() => ensureLeaderboards(nk.asNk(), makeLogger(), config, DEV)).not.toThrow();
  });

  it.each([
    ['operator', (nk: FakeNakama) => nk.leaderboardCreate('gold_season_v1', true, 'descending', 'best', '0 0 * * 1', { kit_settings: kitSettings('0 0 * * 1') }, true), /\(operator\)/],
    ['sort order', (nk: FakeNakama) => nk.leaderboardCreate('gold_season_v1', true, 'ascending', 'increment', '0 0 * * 1', { kit_settings: kitSettings('0 0 * * 1') }, true), /\(sort order\)/],
    ['authoritative', (nk: FakeNakama) => nk.leaderboardCreate('gold_season_v1', false, 'descending', 'increment', '0 0 * * 1', { kit_settings: kitSettings('0 0 * * 1') }, true), /\(authoritative\)/],
    ['cron', (nk: FakeNakama) => nk.leaderboardCreate('gold_season_v1', true, 'descending', 'increment', '0 0 * * 0', { kit_settings: kitSettings('0 0 * * 0') }, true), /\(cron or rank settings\)/],
    ['missing metadata', (nk: FakeNakama) => nk.leaderboardCreate('gold_season_v1', true, 'descending', 'increment', '0 0 * * 1', null, true), /\(cron or rank settings\)/],
    ['several', (nk: FakeNakama) => nk.leaderboardCreate('gold_season_v1', false, 'ascending', 'best', null, null, false), /\(authoritative, sort order, operator, cron or rank settings\)/],
  ])('refuses an existing board with a different %s', (_l, pre, message) => {
    const nk = new FakeNakama();
    pre(nk);
    expect(() => ensureLeaderboards(nk.asNk(), makeLogger(), config, DEV)).toThrow(message);
    expect(() => ensureLeaderboards(nk.asNk(), makeLogger(), config, DEV)).toThrow(/gold_season_v1 already exists.*give it a new id/);
  });

  it('accepts an operator reported in upper case', () => {
    const nk = new FakeNakama();
    nk.leaderboardCreate('gold_season_v1', true, 'descending', 'INCREMENT', '0 0 * * 1', { kit_settings: kitSettings('0 0 * * 1') }, true);
    expect(() => ensureLeaderboards(nk.asNk(), makeLogger(), config, DEV)).not.toThrow();
  });

  it.each([
    ['nothing', () => []],
    ['null', () => null],
  ])('throws when the board cannot be read back (%s)', (_l, result) => {
    const nk = new FakeNakama();
    nk.leaderboardsGetId = result as never;
    expect(() => ensureLeaderboards(nk.asNk(), makeLogger(), config, DEV)).toThrow('leaderboard gold_season_v1 could not be read back after creation');
  });

  it('throws real Errors', () => {
    const nk = new FakeNakama();
    nk.leaderboardsGetId = () => [];
    expect(() => ensureLeaderboards(nk.asNk(), makeLogger(), config, DEV)).toThrow(Error);
  });

  it.each([
    ['dev mode off', {}],
    ['env missing', undefined],
  ])('creates only the weekly leaderboard when %s', (_l, env) => {
    const nk = new FakeNakama();
    const logger = makeLogger();
    ensureLeaderboards(nk.asNk(), logger, config, env as never);
    expect([...nk.boards.keys()]).toEqual(['gold_season_v1']);
    expect(logger.lines).toEqual(['leaderboard gold_season_v1 ready (reset 0 0 * * 1 UTC)']);
  });

  it('names the config key when Nakama rejects the cron', () => {
    const nk = new FakeNakama();
    nk.leaderboardCreate = () => { throw new Error('expects a valid reset schedule'); };
    expect(() => ensureLeaderboards(nk.asNk(), makeLogger(), config, {})).toThrow(
      'could not create leaderboard gold_season_v1 (season.reset_cron "0 0 * * 1" in config/seasons.json): expects a valid reset schedule',
    );
  });

  it('names the test cron key in dev mode', () => {
    const nk = new FakeNakama();
    const real = nk.leaderboardCreate.bind(nk);
    nk.leaderboardCreate = (id: string, ...rest: unknown[]) => {
      if (id === 'gold_season_test_v1') throw 'bad cron';
      return (real as (...a: unknown[]) => void)(id, ...rest);
    };
    expect(() => ensureLeaderboards(nk.asNk(), makeLogger(), config, DEV)).toThrow(
      'could not create leaderboard gold_season_test_v1 (season.test_reset_cron "* * * * *" in config/seasons.json): bad cron',
    );
  });
});
