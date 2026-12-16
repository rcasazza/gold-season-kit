// Loads the real build output in an isolated VM context (no `exports`, `require` or
// `module`, like goja) and drives InitModule with a mock initializer.
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { makeCtx, makeLogger, nk } from './helpers';

const BUNDLE = path.join(__dirname, '..', 'build', 'index.js');

type Registered = { id: string; fn: Function };

const SRC = path.join(__dirname, '..', 'src');

function newestSourceMtime(): number {
  return Math.max(...fs.readdirSync(SRC).map((f) => fs.statSync(path.join(SRC, f)).mtimeMs));
}

function loadBundle() {
  if (!fs.existsSync(BUNDLE)) {
    throw new Error('build/index.js missing: run `npm run build` first');
  }
  if (fs.statSync(BUNDLE).mtimeMs < newestSourceMtime()) {
    throw new Error('build/index.js is older than src/: run `npm run build` (npm test does this)');
  }
  const context = vm.createContext({});
  new vm.Script(fs.readFileSync(BUNDLE, 'utf8'), { filename: 'index.js' }).runInContext(context);
  return context as { InitModule?: Function; helloRpc?: Function };
}

function init(env: Record<string, string> = {}) {
  const sandbox = loadBundle();
  const rpcs: Registered[] = [];
  const initializer = {
    registerRpc: (id: string, fn: Function) => rpcs.push({ id, fn }),
  };
  const logger = makeLogger();
  sandbox.InitModule!(makeCtx({ env }), logger, nk, initializer);
  return { sandbox, rpcs, logger };
}

describe('built bundle', () => {
  it('runs as a plain script and defines InitModule globally', () => {
    expect(typeof loadBundle().InitModule).toBe('function');
  });

  it('registers exactly the expected RPCs', () => {
    expect(init().rpcs.map((r) => r.id)).toEqual(['hello']);
  });

  it('registers top-level functions (Nakama looks handlers up by global name)', () => {
    const { sandbox, rpcs } = init();
    expect(rpcs[0].fn).toBe(sandbox.helloRpc);
  });

  it('logs the version and dev mode off by default', () => {
    expect(init().logger.lines).toEqual(['gold-season-kit 0.1.0 loaded (dev mode: off)']);
  });

  it('logs dev mode on when DEV_MODE=true', () => {
    expect(init({ DEV_MODE: 'true' }).logger.lines).toEqual(['gold-season-kit 0.1.0 loaded (dev mode: on)']);
  });

  it('the bundled hello RPC answers', () => {
    const { rpcs } = init();
    const out = JSON.parse(rpcs[0].fn(makeCtx(), makeLogger(), nk, '{"name":"Ada"}'));
    expect(out.message).toBe('hello Ada');
  });

  it('the bundled hello RPC throws plain error objects', () => {
    const { rpcs } = init();
    let thrown: unknown;
    try {
      rpcs[0].fn(makeCtx(), makeLogger(), nk, '{"name":5}');
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toEqual({ code: 3, message: 'name must be a string' });
  });
});
