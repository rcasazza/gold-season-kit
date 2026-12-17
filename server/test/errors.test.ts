import { Code, rpcError } from '../src/errors';

describe('rpcError', () => {
  it('returns a plain object with code and message, not an Error', () => {
    const err = rpcError(Code.INVALID_ARGUMENT, 'bad');
    expect(err).toEqual({ code: 3, message: 'bad' });
    expect(err).not.toBeInstanceOf(Error);
    expect(Object.getPrototypeOf(err)).toBe(Object.prototype);
  });

  it('uses the gRPC numbers from nakama-common v1.50.0', () => {
    expect(Code).toEqual({
      INVALID_ARGUMENT: 3,
      NOT_FOUND: 5,
      ALREADY_EXISTS: 6,
      PERMISSION_DENIED: 7,
      RESOURCE_EXHAUSTED: 8,
      FAILED_PRECONDITION: 9,
      INTERNAL: 13,
      UNAVAILABLE: 14,
    });
  });
});
