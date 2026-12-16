import { Code, rpcError } from './errors';
import { isDevMode } from './env';
import { allowKeys, parseObjectPayload } from './payload';
import { KIT_VERSION } from './version';

export const NAME_MAX_LENGTH = 32;

// Smoke-test RPC. Input: optional {"name": string, 1 to 32 characters after trimming}.
// Callable by players and by the server (http_key); user_id is null for the server.
export function helloRpc(
  ctx: nkruntime.Context,
  _logger: nkruntime.Logger,
  _nk: nkruntime.Nakama,
  payload: string,
): string {
  const input = parseObjectPayload(payload);
  allowKeys(input, ['name']);

  let name = 'player';
  if (input.name !== undefined) {
    if (typeof input.name !== 'string') {
      throw rpcError(Code.INVALID_ARGUMENT, 'name must be a string');
    }
    const trimmed = input.name.trim();
    if (trimmed.length < 1 || trimmed.length > NAME_MAX_LENGTH) {
      throw rpcError(Code.INVALID_ARGUMENT, 'name must be 1 to ' + NAME_MAX_LENGTH + ' characters');
    }
    name = trimmed;
  }

  return JSON.stringify({
    message: 'hello ' + name,
    user_id: ctx.userId ? ctx.userId : null,
    dev_mode: isDevMode(ctx.env),
    kit_version: KIT_VERSION,
  });
}
