import { Code } from '../src/errors';
import { NAME_MAX_LENGTH, helloRpc } from '../src/hello';
import { KIT_VERSION } from '../src/version';
import { expectRpcError, makeCtx, makeLogger, nk } from './helpers';

const INVALID = Code.INVALID_ARGUMENT;

function call(payload: string, ctx = makeCtx()) {
  return JSON.parse(helloRpc(ctx, makeLogger(), nk, payload));
}

describe('helloRpc', () => {
  describe('success', () => {
    it('greets "player" with no payload and returns all fields', () => {
      expect(call('')).toEqual({
        message: 'hello player',
        user_id: 'user-1',
        dev_mode: false,
        kit_version: KIT_VERSION,
      });
    });

    it('returns a string, as Nakama requires', () => {
      expect(typeof helloRpc(makeCtx(), makeLogger(), nk, '')).toBe('string');
    });

    it('greets "player" with an empty object', () => {
      expect(call('{}').message).toBe('hello player');
    });

    it('uses the given name', () => {
      expect(call('{"name":"Ada"}').message).toBe('hello Ada');
    });

    it('trims surrounding whitespace from the name', () => {
      expect(call('{"name":"  Ada \\n"}').message).toBe('hello Ada');
    });

    it('accepts a 1-character name', () => {
      expect(call('{"name":"A"}').message).toBe('hello A');
    });

    it('accepts a name at the maximum length', () => {
      const name = 'n'.repeat(NAME_MAX_LENGTH);
      expect(call(JSON.stringify({ name })).message).toBe('hello ' + name);
    });

    it('accepts a max-length name padded with spaces (trimmed first)', () => {
      const name = 'n'.repeat(NAME_MAX_LENGTH);
      expect(call(JSON.stringify({ name: '   ' + name + '   ' })).message).toBe('hello ' + name);
    });

    it('accepts non-ASCII names', () => {
      expect(call('{"name":"Zoë"}').message).toBe('hello Zoë');
    });

    it('reports dev mode on', () => {
      expect(call('', makeCtx({ env: { DEV_MODE: 'true' } })).dev_mode).toBe(true);
    });

    it('reports a null user id for server calls (http_key)', () => {
      const ctx = makeCtx();
      delete (ctx as { userId?: string }).userId;
      expect(call('', ctx).user_id).toBeNull();
    });

    it('reports a null user id when it is empty', () => {
      expect(call('', makeCtx({ userId: '' })).user_id).toBeNull();
    });
  });

  describe('rejects with invalid argument', () => {
    it('a name one character over the maximum', () => {
      const name = 'n'.repeat(NAME_MAX_LENGTH + 1);
      expectRpcError(() => call(JSON.stringify({ name })), INVALID, 'name must be 1 to 32 characters');
    });

    it.each([
      ['empty', ''],
      ['whitespace only', '   '],
    ])('an %s name', (_label, name) => {
      expectRpcError(() => call(JSON.stringify({ name })), INVALID, 'name must be 1 to 32 characters');
    });

    it.each([
      ['number', 5],
      ['null', null],
      ['boolean', true],
      ['object', { first: 'Ada' }],
      ['array', ['Ada']],
    ])('a %s name', (_label, name) => {
      expectRpcError(() => call(JSON.stringify({ name })), INVALID, 'name must be a string');
    });

    it('an unknown field', () => {
      expectRpcError(() => call('{"nme":"Ada"}'), INVALID, 'unknown field: nme');
    });

    it('an unknown field alongside a valid name', () => {
      expectRpcError(() => call('{"name":"Ada","extra":1}'), INVALID, 'unknown field: extra');
    });

    it('invalid JSON', () => {
      expectRpcError(() => call('{name:"Ada"}'), INVALID, 'payload must be valid JSON');
    });

    it('a non-object payload', () => {
      expectRpcError(() => call('["Ada"]'), INVALID, 'payload must be a JSON object');
    });
  });
});
