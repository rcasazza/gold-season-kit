// Loads the real build output in an isolated VM context (no `exports`, `require` or
// `module`, like goja) and drives InitModule with a mock initializer.
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { FakeNakama } from './fakeNakama';
import { makeCtx, makeLogger } from './helpers';

const BUNDLE = path.join(__dirname, '..', 'build', 'index.js');

type Registered = { id: string; fn: Function };

// Everything compiled into the bundle: TypeScript source and the season config.
const INPUT_DIRS = ['src', 'config'].map((d) => path.join(__dirname, '..', d));

function newestSourceMtime(): number {
  return Math.max(...INPUT_DIRS.flatMap((dir) => fs.readdirSync(dir).map((f) => fs.statSync(path.join(dir, f)).mtimeMs)));
}

function loadBundle() {
  if (!fs.existsSync(BUNDLE)) {
    throw new Error('build/index.js missing: run `npm run build` first');
  }
  if (fs.statSync(BUNDLE).mtimeMs < newestSourceMtime()) {
    throw new Error('build/index.js is older than src/ or config/: run `npm run build` (npm test does this)');
  }
  const context = vm.createContext({});
  new vm.Script(fs.readFileSync(BUNDLE, 'utf8'), { filename: 'index.js' }).runInContext(context);
  return context as { InitModule?: Function; helloRpc?: Function };
}

function init(env: Record<string, string> = {}, fake = new FakeNakama()) {
  const nk = fake.asNk();
  const sandbox = loadBundle();
  const rpcs: Registered[] = [];
  const hooks: Function[] = [];
  const storageHooks: { kind: string; fn: Function }[] = [];
  const initializer = {
    registerRpc: (id: string, fn: Function) => rpcs.push({ id, fn }),
    registerLeaderboardReset: (fn: Function) => hooks.push(fn),
    registerBeforeWriteStorageObjects: (fn: Function) => storageHooks.push({ kind: 'write', fn }),
    registerBeforeDeleteStorageObjects: (fn: Function) => storageHooks.push({ kind: 'delete', fn }),
  };
  const logger = makeLogger();
  sandbox.InitModule!(makeCtx({ env }), logger, nk, initializer);
  return { sandbox, rpcs, hooks, storageHooks, logger, fake, nk };
}

describe('built bundle', () => {
  it('runs as a plain script and defines InitModule globally', () => {
    expect(typeof loadBundle().InitModule).toBe('function');
  });

  it('registers exactly the expected RPCs', () => {
    expect(init().rpcs.map((r) => r.id)).toEqual(['hello', 'season_info', 'season_submit', 'season_claim', 'season_settle', 'daily_status', 'daily_claim', 'dev_set_day_offset']);
  });

  it('registers top-level functions (Nakama looks handlers up by global name)', () => {
    const { sandbox, rpcs } = init();
    const s = sandbox as Record<string, unknown>;
    expect(rpcs.map((r) => r.fn)).toEqual([s.helloRpc, s.seasonInfoRpc, s.seasonSubmitRpc, s.seasonClaimRpc, s.seasonSettleRpc, s.dailyStatusRpc, s.dailyClaimRpc, s.devSetDayOffsetRpc]);
  });

  it('registers the reset hook as a top-level function', () => {
    const { sandbox, hooks } = init();
    expect(hooks).toEqual([(sandbox as Record<string, unknown>).onLeaderboardReset]);
  });

  it('registers the storage guards as top-level functions, and they refuse kit collections', () => {
    const { sandbox, storageHooks } = init();
    const s = sandbox as Record<string, unknown>;
    expect(storageHooks).toEqual([
      { kind: 'write', fn: s.beforeWriteStorageObjects },
      { kind: 'delete', fn: s.beforeDeleteStorageObjects },
    ]);
    const write = storageHooks[0].fn;
    let thrown: unknown;
    try {
      write(makeCtx({ userId: 'u' }), makeLogger(), new FakeNakama().asNk(), { objects: [{ collection: 'season_rewards', key: 'k', value: '{}' }] });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toEqual({ code: 7, message: 'season_rewards is written by the server only' });
    const ok = { objects: [{ collection: 'my_game', key: 'k', value: '{}' }] };
    expect(write(makeCtx({ userId: 'u' }), makeLogger(), new FakeNakama().asNk(), ok)).toBe(ok);
  });

  it('logs the version and dev mode off by default', () => {
    expect(init().logger.lines).toEqual([
      'leaderboard gold_season_v1 ready (reset 0 0 * * 1 UTC)',
      'startup season check gold_season_v1: empty',
      'gold-season-kit 0.1.2 loaded (dev mode: off)',
    ]);
  });

  it('logs dev mode on when DEV_MODE=true', () => {
    const lines = init({ DEV_MODE: 'true' }).logger.lines;
    expect(lines.pop()).toBe('gold-season-kit 0.1.2 loaded (dev mode: on)');
    expect(lines.pop()).toMatch(/^DEV_MODE is on: .*players can shift their own daily-reward date/);
  });

  it('the bundled hello RPC answers', () => {
    const { rpcs } = init();
    const { nk } = init();
    const out = JSON.parse(rpcs[0].fn(makeCtx(), makeLogger(), nk, '{"name":"Ada"}'));
    expect(out.message).toBe('hello Ada');
  });

  it('the bundled hello RPC throws plain error objects', () => {
    const { rpcs } = init();
    let thrown: unknown;
    try {
      rpcs[0].fn(makeCtx(), makeLogger(), init().nk, '{"name":5}');
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toEqual({ code: 3, message: 'name must be a string' });
  });

  it('InitModule creates only the weekly leaderboard in production', () => {
    expect([...init().fake.boards.keys()]).toEqual(['gold_season_v1']);
  });

  it('InitModule also creates the per-minute test leaderboard in dev mode', () => {
    expect([...init({ DEV_MODE: 'true' }).fake.boards.keys()]).toEqual(['gold_season_v1', 'gold_season_test_v1']);
  });

  it('InitModule throws (Nakama refuses to start) when a leaderboard has other settings', () => {
    const fake = new FakeNakama();
    fake.leaderboardCreate('gold_season_v1', true, 'descending', 'best', '0 0 * * 1', null, true);
    expect(() => init({}, fake)).toThrow(/gold_season_v1 already exists with different settings/);
  });

  it('the bundled season RPCs submit and report', () => {
    const { rpcs, nk } = init({ DEV_MODE: 'true' });
    const byId = Object.fromEntries(rpcs.map((r) => [r.id, r.fn]));
    const ctx = makeCtx({ userId: 'u1', username: 'Ada', env: { DEV_MODE: 'true' } });
    const sub = JSON.parse(byId.season_submit(ctx, makeLogger(), nk, '{"gold":7}'));
    expect(sub).toEqual(expect.objectContaining({ score: 7, rank: 1, season_id: 'gold_season_test_v1' }));
    const out = JSON.parse(byId.season_info(ctx, makeLogger(), nk, ''));
    expect(out.me).toEqual({ rank: 1, score: 7 });
  });

  it('InitModule settles a season that ended while the server was down', () => {
    const fake = new FakeNakama();
    fake.leaderboardCreate('gold_season_v1', true, 'descending', 'increment', '0 0 * * 1', { kit_settings: 'authoritative=1;sort=desc;op=increment;cron=0 0 * * 1;rank=1' }, true);
    fake.leaderboardRecordWrite('gold_season_v1', 'u1', 'Ada', 40, 0, undefined, 'increment');
    const ended = fake.endPeriod();
    const { logger } = init({}, fake);
    expect(logger.lines).toContain('startup season check gold_season_v1: settled');
    expect(fake.storage.get(fake.sk('season_rewards', 'gold_season_v1:' + ended, 'u1'))!.value.gold).toBe(500);
  });

  it('InitModule still starts when the startup settlement fails', () => {
    const fake = new FakeNakama();
    fake.leaderboardCreate('gold_season_v1', true, 'descending', 'increment', '0 0 * * 1', { kit_settings: 'authoritative=1;sort=desc;op=increment;cron=0 0 * * 1;rank=1' }, true);
    fake.leaderboardRecordWrite('gold_season_v1', 'u1', 'Ada', 40, 0, undefined, 'increment');
    fake.endPeriod();
    fake.storageRead = () => { throw new Error('db down'); };
    const { logger, rpcs } = init({}, fake);
    expect(logger.lines).toContain('startup season check gold_season_v1 failed: db down (run season_settle to retry)');
    expect(rpcs).toHaveLength(8);
  });
});
