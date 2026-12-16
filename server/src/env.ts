// Runtime env comes from Nakama's `runtime.env` setting or `--runtime.env KEY=VALUE` flags
// and is exposed as ctx.env (string values only).
// https://heroiclabs.com/docs/nakama/getting-started/configuration/#runtime
export function isDevMode(env: { [key: string]: string } | null | undefined): boolean {
  if (!env) {
    return false;
  }
  const value = env['DEV_MODE'];
  return typeof value === 'string' && value.trim().toLowerCase() === 'true';
}
