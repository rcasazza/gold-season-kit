// eslint-disable-next-line @typescript-eslint/no-require-imports
const { checkBundle } = require('../scripts/check-bundle.js');

const GOOD = `
function helloRpc(ctx, logger, nk, payload) { return '{}'; }
function otherRpc(ctx, logger, nk, payload) { return '{}'; }
function onReset(ctx, logger, nk, lb, reset) {}
function InitModule(ctx, logger, nk, initializer) {
  initializer.registerRpc('hello', helloRpc);
  initializer.registerRpc('other', otherRpc);
  initializer.registerLeaderboardReset(onReset);
  logger.info('loaded');
}
!InitModule && InitModule.bind(null);
`;

function errorsFor(source: string): string[] {
  return checkBundle(source).errors;
}

describe('checkBundle', () => {
  describe('accepts', () => {
    it('a valid bundle and lists registrations', () => {
      const result = checkBundle(GOOD);
      expect(result.errors).toEqual([]);
      expect(result.registrations).toEqual([
        { method: 'registerRpc', id: 'hello', handler: 'helloRpc' },
        { method: 'registerRpc', id: 'other', handler: 'otherRpc' },
        { method: 'registerLeaderboardReset', handler: 'onReset' },
      ]);
    });

    it('a different name for the initializer parameter', () => {
      expect(errorsFor(GOOD.replace(/initializer/g, 'init'))).toEqual([]);
    });

    it('`exports` or `require` used as a property name or object key', () => {
      const src = GOOD.replace("logger.info('loaded');", "var o = { exports: 1, require: 2 }; o.module = o.exports;");
      expect(errorsFor(src)).toEqual([]);
    });

    it('local variables, parameters and catch bindings named module, exports or require', () => {
      const src = GOOD + `
function describe(module, reward) { return module + reward; }
function f() { var exports = 1; try { return exports; } catch (require) { return 0; } }`;
      expect(errorsFor(src)).toEqual([]);
    });

    it('registration as a direct statement inside a try block', () => {
      const src = GOOD.replace(
        "initializer.registerRpc('other', otherRpc);",
        "try { initializer.registerRpc('other', otherRpc); } catch (e) { logger.error('x'); }",
      );
      expect(errorsFor(src)).toEqual([]);
    });
  });

  describe('rejects', () => {
    it('registration nested inside an if within a try block', () => {
      const src = GOOD.replace(
        "initializer.registerRpc('other', otherRpc);",
        "try { if (ctx) { initializer.registerRpc('other', otherRpc); } } catch (e) {}",
      );
      expect(errorsFor(src)).toEqual([expect.stringMatching(/must be a direct statement/)]);
    });

    it('registration inside a catch block', () => {
      const src = GOOD.replace(
        "initializer.registerRpc('other', otherRpc);",
        "try { logger.info('a'); } catch (e) { initializer.registerRpc('other', otherRpc); }",
      );
      expect(errorsFor(src)).toEqual([expect.stringMatching(/must be a direct statement/)]);
    });

    it('ES2015+ syntax', () => {
      expect(errorsFor(GOOD.replace('function helloRpc', 'const x = 1;\nfunction helloRpc'))[0]).toMatch(/not valid ES5/);
    });

    it('arrow functions', () => {
      expect(errorsFor(GOOD + '\nvar f = () => 1;')[0]).toMatch(/not valid ES5/);
    });

    it('ES module syntax', () => {
      expect(errorsFor(GOOD + '\nexport { helloRpc };')[0]).toMatch(/not valid ES5/);
    });

    it('a missing InitModule', () => {
      expect(errorsFor(GOOD.replace(/InitModule/g, 'Init'))).toContain('no top-level function declaration named InitModule');
    });

    it('InitModule assigned to a variable instead of declared', () => {
      const src = GOOD.replace('function InitModule(', 'var InitModule = function (').replace(/\n!InitModule.*$/m, '');
      expect(errorsFor(src)).toContain('no top-level function declaration named InitModule');
    });

    it('InitModule with the wrong number of parameters', () => {
      const src = GOOD.replace('InitModule(ctx, logger, nk, initializer)', 'InitModule(ctx, logger, initializer)');
      expect(errorsFor(src)).toContain('InitModule must take 4 parameters (ctx, logger, nk, initializer)');
    });

    it.each(['exports', 'module', 'require'])('use of CommonJS `%s`', (name) => {
      const src = GOOD + `\n${name === 'require' ? 'require("x")' : name + '.x = 1'};`;
      expect(errorsFor(src)).toContain('uses `' + name + "`, which does not exist in Nakama's JS runtime");
    });

    it('registration inside an if block', () => {
      const src = GOOD.replace(
        "initializer.registerRpc('other', otherRpc);",
        "if (ctx.env.DEV_MODE) { initializer.registerRpc('other', otherRpc); }",
      );
      expect(errorsFor(src)).toEqual([expect.stringMatching(/registerRpc at line \d+: must be a direct statement/)]);
    });

    it('registration inside a helper function', () => {
      const src = GOOD.replace(
        "initializer.registerRpc('other', otherRpc);",
        '',
      ) + "\nfunction helper(initializer) { initializer.registerRpc('other', otherRpc); }";
      expect(errorsFor(src)).toEqual([expect.stringMatching(/must be a direct statement/)]);
    });

    it('registration on something other than the 4th parameter', () => {
      const src = GOOD.replace("initializer.registerRpc('other'", "nk.registerRpc('other'");
      expect(errorsFor(src)).toEqual([expect.stringMatching(/must be called on InitModule's 4th parameter/)]);
    });

    it('an inline function handler', () => {
      const src = GOOD.replace("registerRpc('other', otherRpc)", "registerRpc('other', function () { return ''; })");
      expect(errorsFor(src)).toEqual([expect.stringMatching(/handler must be a top-level function passed by name/)]);
    });

    it('a handler name that is not a top-level function', () => {
      const src = GOOD.replace("registerRpc('other', otherRpc)", "registerRpc('other', missingRpc)");
      expect(errorsFor(src)).toEqual([expect.stringMatching(/handler must be a top-level function/)]);
    });

    it('a non-literal RPC id', () => {
      const src = GOOD.replace("registerRpc('other', otherRpc)", 'registerRpc(ID, otherRpc)');
      expect(errorsFor(src)).toEqual([expect.stringMatching(/RPC id must be a string literal/)]);
    });

    it('a registerRpc call with no handler', () => {
      const src = GOOD.replace("registerRpc('other', otherRpc)", "registerRpc('other')");
      expect(errorsFor(src)).toEqual([expect.stringMatching(/no handler passed/)]);
    });

    it('a hook registration with no handler', () => {
      const src = GOOD.replace('registerLeaderboardReset(onReset)', 'registerLeaderboardReset()');
      expect(errorsFor(src)).toEqual([expect.stringMatching(/registerLeaderboardReset at line \d+: no handler passed/)]);
    });

    it('an uppercase RPC id', () => {
      const src = GOOD.replace("registerRpc('other'", "registerRpc('Other'");
      expect(errorsFor(src)).toEqual([expect.stringMatching(/"Other" must be lowercase/)]);
    });

    it('a duplicate RPC id', () => {
      const src = GOOD.replace("registerRpc('other'", "registerRpc('hello'");
      expect(errorsFor(src)).toEqual([expect.stringMatching(/"hello" registered twice/)]);
    });
  });
});
