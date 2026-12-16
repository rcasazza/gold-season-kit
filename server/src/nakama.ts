// String values for the typings' `const enum`s (nkruntime.SortOrder, Operator,
// OverrideOperator), which cannot be referenced from bundled code.
export const SORT_DESCENDING = 'descending' as nkruntime.SortOrder;
export const OPERATOR_INCREMENT = 'increment' as nkruntime.Operator;
export const OVERRIDE_INCREMENT = 'increment' as nkruntime.OverrideOperator;

// How leaderboardsGetId reports these settings (Nakama v3.43.0,
// runtime_javascript_nakama.go and leaderboard_cache.go).
export const SORT_ORDER_DESCENDING_NUMBER = 1;
export const OPERATOR_INCREMENT_NAME = 'increment';

// A storage write rejected by its version check (or "*" on an existing object) throws
// "failed to write storage objects: Storage write rejected - version check failed."
// Permission rejections share the "Storage write rejected" prefix, so match the suffix.
export function isStorageVersionConflict(err: unknown): boolean {
  const message = err && typeof (err as { message?: unknown }).message === 'string' ? (err as { message: string }).message : String(err);
  return message.indexOf('version check failed') >= 0;
}

// Ranks are 0 while Nakama's rank cache warms up after startup, or when ranks are off.
export function rankOrNull(rank: number | undefined | null): number | null {
  return typeof rank === 'number' && rank > 0 ? rank : null;
}
