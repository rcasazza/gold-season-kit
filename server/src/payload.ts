import { Code, rpcError } from './errors';

export const MAX_PAYLOAD_LENGTH = 4096;
const MAX_KEY_IN_MESSAGE = 32;

export type JsonObject = { [key: string]: unknown };

// Parses an RPC payload that must be a JSON object. An empty or whitespace-only payload
// means "no input" and returns {}. Everything else that is not a JSON object is rejected.
export function parseObjectPayload(payload: string | null | undefined): JsonObject {
  if (payload === null || payload === undefined) {
    return {};
  }
  if (payload.length > MAX_PAYLOAD_LENGTH) {
    throw rpcError(Code.INVALID_ARGUMENT, 'payload too large');
  }
  if (payload.trim() === '') {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch (e) {
    throw rpcError(Code.INVALID_ARGUMENT, 'payload must be valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw rpcError(Code.INVALID_ARGUMENT, 'payload must be a JSON object');
  }
  return parsed as JsonObject;
}

// Rejects any field not in `allowed`, so typos such as {"gld": 5} fail loudly.
export function allowKeys(input: JsonObject, allowed: string[]): void {
  for (const key in input) {
    if (Object.prototype.hasOwnProperty.call(input, key) && allowed.indexOf(key) < 0) {
      const shown = key.length > MAX_KEY_IN_MESSAGE ? key.substring(0, MAX_KEY_IN_MESSAGE) + '...' : key;
      throw rpcError(Code.INVALID_ARGUMENT, 'unknown field: ' + shown);
    }
  }
}
