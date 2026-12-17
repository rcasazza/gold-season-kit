import { getConfig } from './config';
import { dailyClaimRpc, dailyStatusRpc, devSetDayOffsetRpc } from './daily';
import { isDevMode } from './env';
import { beforeDeleteStorageObjects, beforeWriteStorageObjects } from './guard';
import { helloRpc } from './hello';
import { ensureLeaderboards } from './leaderboard';
import { seasonClaimRpc } from './claim';
import { seasonInfoRpc, seasonSubmitRpc } from './season';
import { onLeaderboardReset, seasonSettleRpc, settleOnStartup } from './settle';
import { KIT_VERSION } from './version';

// Nakama finds RPC handlers by reading this function's source: every
// initializer.registerRpc('id', fn) must be a direct statement in this body, `fn` must be
// a top-level function, and `initializer` must be the 4th parameter. Registration inside
// `if`, loops or helpers fails at startup. scripts/check-bundle.js enforces this.
// See server/runtime_javascript_init.go in Nakama v3.43.0.
function InitModule(
  ctx: nkruntime.Context,
  logger: nkruntime.Logger,
  nk: nkruntime.Nakama,
  initializer: nkruntime.Initializer,
): void {
  // Throws on invalid config or a leaderboard with unexpected settings, so Nakama stops.
  ensureLeaderboards(nk, logger, getConfig(), ctx.env);
  initializer.registerRpc('hello', helloRpc);
  initializer.registerRpc('season_info', seasonInfoRpc);
  initializer.registerRpc('season_submit', seasonSubmitRpc);
  initializer.registerRpc('season_claim', seasonClaimRpc);
  initializer.registerRpc('season_settle', seasonSettleRpc);
  initializer.registerRpc('daily_status', dailyStatusRpc);
  initializer.registerRpc('daily_claim', dailyClaimRpc);
  // Always registered (registration cannot be conditional); rejects unless DEV_MODE=true.
  initializer.registerRpc('dev_set_day_offset', devSetDayOffsetRpc);
  initializer.registerLeaderboardReset(onLeaderboardReset);
  // Clients may not create, change or delete the kit's storage objects (see guard.ts).
  initializer.registerBeforeWriteStorageObjects(beforeWriteStorageObjects);
  initializer.registerBeforeDeleteStorageObjects(beforeDeleteStorageObjects);
  // Settles a season that ended while the server was down. Never throws.
  settleOnStartup(nk, logger, ctx.env);
  if (isDevMode(ctx.env)) {
    logger.warn('DEV_MODE is on: per-minute test season, and players can shift their own daily-reward date. Never use it in production.');
  }
  logger.info('gold-season-kit %s loaded (dev mode: %s)', KIT_VERSION, isDevMode(ctx.env) ? 'on' : 'off');
}

// Reference InitModule so Rollup does not remove it (Heroic's documented Rollup setup).
// main.ts must export nothing: goja has no `exports` object.
!InitModule && InitModule.bind(null);
