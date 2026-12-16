import { Code } from '../src/errors';
import { MAX_PAYLOAD_LENGTH, allowKeys, parseObjectPayload } from '../src/payload';
import { expectRpcError } from './helpers';

const INVALID = Code.INVALID_ARGUMENT;

describe('parseObjectPayload', () => {
  describe('accepts', () => {
    it.each([
      ['empty string', ''],
      ['whitespace only', ' \n\t '],
    ])('%s as no input', (_label, payload) => {
      expect(parseObjectPayload(payload)).toEqual({});
    });

    it('null and undefined as no input', () => {
      expect(parseObjectPayload(null)).toEqual({});
      expect(parseObjectPayload(undefined)).toEqual({});
    });

    it('an empty object', () => {
      expect(parseObjectPayload('{}')).toEqual({});
    });

    it('an object with fields, including nested values', () => {
      expect(parseObjectPayload('{"a":1,"b":{"c":[true]}}')).toEqual({ a: 1, b: { c: [true] } });
    });

    it('surrounding whitespace', () => {
      expect(parseObjectPayload('  {"a":1}  ')).toEqual({ a: 1 });
    });

    it('a payload of exactly the maximum length', () => {
      const filler = 'x'.repeat(MAX_PAYLOAD_LENGTH - '{"a":""}'.length);
      const payload = '{"a":"' + filler + '"}';
      expect(payload.length).toBe(MAX_PAYLOAD_LENGTH);
      expect(parseObjectPayload(payload)).toEqual({ a: filler });
    });
  });

  describe('rejects with invalid argument', () => {
    it('a payload one character over the maximum, before parsing', () => {
      const payload = ' '.repeat(MAX_PAYLOAD_LENGTH + 1);
      expectRpcError(() => parseObjectPayload(payload), INVALID, 'payload too large');
    });

    it.each([
      ['truncated JSON', '{"a":'],
      ['single quotes', "{'a':1}"],
      ['trailing comma', '{"a":1,}'],
      ['bare word', 'hello'],
    ])('%s', (_label, payload) => {
      expectRpcError(() => parseObjectPayload(payload), INVALID, 'payload must be valid JSON');
    });

    it.each([
      ['null', 'null'],
      ['array', '[]'],
      ['array of objects', '[{"a":1}]'],
      ['number', '5'],
      ['string', '"x"'],
      ['boolean', 'true'],
    ])('JSON %s', (_label, payload) => {
      expectRpcError(() => parseObjectPayload(payload), INVALID, 'payload must be a JSON object');
    });
  });
});

describe('allowKeys', () => {
  it('accepts an empty object', () => {
    expect(() => allowKeys({}, ['name'])).not.toThrow();
  });

  it('accepts only allowed keys', () => {
    expect(() => allowKeys({ name: 'x', gold: 1 }, ['name', 'gold'])).not.toThrow();
  });

  it('rejects an unknown key and names it', () => {
    expectRpcError(() => allowKeys({ gld: 5 }, ['gold']), INVALID, 'unknown field: gld');
  });

  it('rejects when allowed list is empty', () => {
    expectRpcError(() => allowKeys({ a: 1 }, []), INVALID, 'unknown field: a');
  });

  it('truncates a long unknown key in the message', () => {
    const key = 'k'.repeat(100);
    expectRpcError(() => allowKeys({ [key]: 1 }, []), INVALID, 'unknown field: ' + 'k'.repeat(32) + '...');
  });

  it('does not truncate a key of exactly 32 characters', () => {
    const key = 'k'.repeat(32);
    expectRpcError(() => allowKeys({ [key]: 1 }, []), INVALID, 'unknown field: ' + key);
  });

  it('ignores inherited properties', () => {
    const input = Object.create({ inherited: 1 });
    input.name = 'x';
    expect(() => allowKeys(input, ['name'])).not.toThrow();
  });

  it('rejects __proto__ sent as a JSON key', () => {
    const input = parseObjectPayload('{"__proto__":{"x":1}}');
    expectRpcError(() => allowKeys(input, ['name']), INVALID, 'unknown field: __proto__');
  });
});
