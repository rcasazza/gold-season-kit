import { requireUserId } from '../src/auth';
import { Code } from '../src/errors';
import { expectRpcError, makeCtx } from './helpers';

describe('requireUserId', () => {
  it('returns the user id for a player session', () => {
    expect(requireUserId(makeCtx({ userId: 'abc' }))).toBe('abc');
  });

  it('rejects a server call where userId is absent', () => {
    const ctx = makeCtx();
    delete (ctx as { userId?: string }).userId;
    expectRpcError(() => requireUserId(ctx), Code.PERMISSION_DENIED, 'a player session is required');
  });

  it('rejects an empty user id', () => {
    expectRpcError(() => requireUserId(makeCtx({ userId: '' })), Code.PERMISSION_DENIED);
  });

  it('rejects a non-string user id', () => {
    expectRpcError(() => requireUserId(makeCtx({ userId: 42 as unknown as string })), Code.PERMISSION_DENIED);
  });
});
