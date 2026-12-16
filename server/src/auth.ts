import { Code, rpcError } from './errors';

// Calls made with the server http_key have no user: ctx.userId is absent.
// Player-only RPCs call this first.
export function requireUserId(ctx: nkruntime.Context): string {
  const userId = ctx.userId;
  if (typeof userId !== 'string' || userId === '') {
    throw rpcError(Code.PERMISSION_DENIED, 'a player session is required');
  }
  return userId;
}
