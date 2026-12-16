// Minimal hand-written mocks for the nkruntime objects the module uses.
export function makeCtx(overrides: Partial<nkruntime.Context> = {}): nkruntime.Context {
  return { env: {}, userId: 'user-1', ...overrides } as unknown as nkruntime.Context;
}

export function makeLogger(): nkruntime.Logger & { lines: string[] } {
  const lines: string[] = [];
  const log = (format: string, ...params: unknown[]) => {
    let i = 0;
    lines.push(format.replace(/%[sdv]/g, () => String(params[i++])));
  };
  return { lines, info: log, warn: log, error: log, debug: log } as unknown as nkruntime.Logger & { lines: string[] };
}

export const nk = {} as nkruntime.Nakama;

export function expectRpcError(fn: () => unknown, code: number, message?: string | RegExp): void {
  let thrown: unknown;
  try {
    fn();
  } catch (e) {
    thrown = e;
  }
  expect(thrown).toBeDefined();
  expect(thrown).not.toBeInstanceOf(Error);
  expect(thrown).toEqual(expect.objectContaining({ code }));
  if (message !== undefined) {
    expect((thrown as { message: string }).message).toEqual(
      message instanceof RegExp ? expect.stringMatching(message) : message,
    );
  }
}
