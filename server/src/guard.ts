import { DAILY_COLLECTION, DEV_COLLECTION } from './daily';
import { Code, rpcError } from './errors';
import { CLAIMS_COLLECTION, RESULTS_COLLECTION, RETRY_COLLECTION, REWARDS_COLLECTION } from './rewards';
import { RATE_LIMIT_COLLECTION } from './season';

// Collections only the module may write. Nakama's permissionWrite: 0 stops clients changing an
// existing object but not creating a new one, so without these hooks a player could create a
// season reward for themselves and claim it, or a daily streak they never earned.
// Server code (nk.storageWrite and friends) doesn't go through these hooks.
export const PROTECTED_COLLECTIONS = [
  REWARDS_COLLECTION,
  CLAIMS_COLLECTION,
  RESULTS_COLLECTION,
  RETRY_COLLECTION,
  RATE_LIMIT_COLLECTION,
  DAILY_COLLECTION,
  DEV_COLLECTION,
];

function refuse(ctx: nkruntime.Context, logger: nkruntime.Logger, action: string, collection: string): never {
  logger.warn('refused client %s of %s by user %s', action, collection, ctx.userId || '(none)');
  throw rpcError(Code.PERMISSION_DENIED, collection + ' is written by the server only');
}

function protectedCollection(collection: unknown): string | null {
  return typeof collection === 'string' && PROTECTED_COLLECTIONS.indexOf(collection) >= 0 ? collection : null;
}

// Before-hook for the client storage write API: refuses the whole request if any object is in
// a protected collection.
export function beforeWriteStorageObjects(
  ctx: nkruntime.Context,
  logger: nkruntime.Logger,
  nk: nkruntime.Nakama,
  data: nkruntime.WriteStorageObjectsRequest,
): nkruntime.WriteStorageObjectsRequest {
  const objects = (data && data.objects) || [];
  for (let i = 0; i < objects.length; i++) {
    const c = protectedCollection(objects[i] && objects[i].collection);
    if (c !== null) {
      refuse(ctx, logger, 'write', c);
    }
  }
  return data;
}

// Before-hook for the client storage delete API, for the same collections.
export function beforeDeleteStorageObjects(
  ctx: nkruntime.Context,
  logger: nkruntime.Logger,
  nk: nkruntime.Nakama,
  data: nkruntime.DeleteStorageObjectsRequest,
): nkruntime.DeleteStorageObjectsRequest {
  const ids = (data && data.objectIds) || [];
  for (let i = 0; i < ids.length; i++) {
    const c = protectedCollection(ids[i] && ids[i].collection);
    if (c !== null) {
      refuse(ctx, logger, 'delete', c);
    }
  }
  return data;
}
