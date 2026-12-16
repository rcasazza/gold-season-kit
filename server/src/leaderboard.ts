import { KitConfig } from './config';
import { isDevMode } from './env';
import { OPERATOR_INCREMENT, OPERATOR_INCREMENT_NAME, SORT_DESCENDING, SORT_ORDER_DESCENDING_NUMBER } from './nakama';

export function kitSettings(cron: string): string {
  return 'authoritative=1;sort=desc;op=increment;cron=' + cron + ';rank=1';
}

// Creates the weekly season leaderboard (and, in dev mode only, the per-minute test
// leaderboard, so production never runs a per-minute reset), then checks they have the settings the
// kit expects. Nakama's leaderboardCreate returns silently and changes nothing when the id
// already exists (leaderboard_cache.go, v3.43.0), and leaderboards do not report their
// cron, so the expected settings are stored in metadata.kit_settings and compared.
// Throws an Error on mismatch so Nakama does not start with a wrong leaderboard.
export function ensureLeaderboards(
  nk: nkruntime.Nakama,
  logger: nkruntime.Logger,
  config: KitConfig,
  env: { [key: string]: string } | null | undefined,
): void {
  const boards = [{ id: config.season.leaderboard_id, cron: config.season.reset_cron, key: 'reset_cron' }];
  if (isDevMode(env)) {
    boards.push({ id: config.season.test_leaderboard_id, cron: config.season.test_reset_cron, key: 'test_reset_cron' });
  }
  for (let i = 0; i < boards.length; i++) {
    const board = boards[i];
    const settings = kitSettings(board.cron);
    try {
      nk.leaderboardCreate(board.id, true, SORT_DESCENDING, OPERATOR_INCREMENT, board.cron, { kit_settings: settings }, true);
    } catch (e) {
      const reason = e && (e as { message?: string }).message ? (e as { message: string }).message : String(e);
      throw new Error(
        'could not create leaderboard ' + board.id + ' (season.' + board.key + ' "' + board.cron +
          '" in config/seasons.json): ' + reason,
      );
    }

    const found = nk.leaderboardsGetId([board.id]);
    if (!found || found.length !== 1) {
      throw new Error('leaderboard ' + board.id + ' could not be read back after creation');
    }
    const lb = found[0];
    const problems: string[] = [];
    if (lb.authoritative !== true) problems.push('authoritative');
    if (lb.sortOrder !== SORT_ORDER_DESCENDING_NUMBER) problems.push('sort order');
    if (String(lb.operator).toLowerCase() !== OPERATOR_INCREMENT_NAME) problems.push('operator');
    if (!lb.metadata || lb.metadata.kit_settings !== settings) problems.push('cron or rank settings');
    if (problems.length > 0) {
      throw new Error(
        'leaderboard ' + board.id + ' already exists with different settings (' + problems.join(', ') +
          '). Leaderboards cannot be changed: give it a new id in config/seasons.json.',
      );
    }
    logger.info('leaderboard %s ready (reset %s UTC)', board.id, board.cron);
  }
}
