import { isDevMode } from './env';
import { helloRpc } from './hello';
import { KIT_VERSION } from './version';

// Nakama finds RPC handlers by reading this function's source: every
// initializer.registerRpc('id', fn) must be a direct statement in this body, `fn` must be
// a top-level function, and `initializer` must be the 4th parameter. Registration inside
// `if`, loops or helpers fails at startup. scripts/check-bundle.js enforces this.
// See server/runtime_javascript_init.go in Nakama v3.43.0.
function InitModule(
  ctx: nkruntime.Context,
  logger: nkruntime.Logger,
  _nk: nkruntime.Nakama,
  initializer: nkruntime.Initializer,
): void {
  initializer.registerRpc('hello', helloRpc);
  logger.info('gold-season-kit %s loaded (dev mode: %s)', KIT_VERSION, isDevMode(ctx.env) ? 'on' : 'off');
}

// Reference InitModule so Rollup does not remove it (Heroic's documented Rollup setup).
// main.ts must export nothing: goja has no `exports` object.
!InitModule && InitModule.bind(null);
