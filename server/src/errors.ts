// gRPC status codes used by Nakama for RPC errors. Values match `const enum Codes`
// in nakama-common v1.50.0 index.d.ts. Defined here instead of using nkruntime.Codes,
// because an ambient const enum is not inlined under isolated-module compilers.
export const Code = {
  INVALID_ARGUMENT: 3,
  NOT_FOUND: 5,
  ALREADY_EXISTS: 6,
  PERMISSION_DENIED: 7,
  RESOURCE_EXHAUSTED: 8,
  FAILED_PRECONDITION: 9,
  INTERNAL: 13,
  UNAVAILABLE: 14,
} as const;

export interface RpcError {
  message: string;
  code: number;
}

// Nakama maps a thrown plain object's integer `code` to the HTTP/gRPC status and returns
// `message` to the client. A thrown Error instance becomes code 13 (internal) instead.
// https://heroiclabs.com/docs/nakama/server-framework/typescript-runtime/
export function rpcError(code: number, message: string): RpcError {
  return { message: message, code: code };
}
