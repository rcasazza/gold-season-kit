#!/usr/bin/env node
// Fills the season leaderboard with bot players for screenshots and the demo recording.
//
//   node tools/seed_players.js [--count 30] [--submits 1] [--min 1] [--max 50]
//                              [--url http://127.0.0.1:7350] [--server-key defaultkey]
//
// Authenticates devices seed-player-01..NN (the same ids every run, so reruns reuse the
// accounts), names them miner_01..NN, then submits random gold. Respects the server's
// 1-submit-per-second limit per player (measured from the end of the previous response);
// players run in parallel, at most 5 at a time. Exits 1 if any request failed.
'use strict';

const DEFAULTS = { count: 30, submits: 1, min: 1, max: 50, url: 'http://127.0.0.1:7350', serverKey: 'defaultkey', concurrency: 5, spacingMs: 1100, timeoutMs: 10000 };

function parseArgs(argv) {
  const opts = { ...DEFAULTS };
  const names = { '--count': 'count', '--submits': 'submits', '--min': 'min', '--max': 'max', '--url': 'url', '--server-key': 'serverKey' };
  for (let i = 0; i < argv.length; i++) {
    const key = names[argv[i]];
    if (!key) throw new Error('unknown argument: ' + argv[i]);
    const value = argv[++i];
    if (value === undefined) throw new Error('missing value for ' + argv[i - 1]);
    opts[key] = key === 'url' || key === 'serverKey' ? value : Number(value);
  }
  const ints = { count: [1, 99], submits: [1, 20], min: [1, 50], max: [1, 50] };
  for (const [k, [lo, hi]] of Object.entries(ints)) {
    if (!Number.isInteger(opts[k]) || opts[k] < lo || opts[k] > hi) throw new Error(`--${k} must be an integer from ${lo} to ${hi}`);
  }
  if (opts.min > opts.max) throw new Error('--min must not exceed --max');
  if (!/^https?:\/\/[^/]+$/.test(opts.url)) throw new Error('--url must look like http://host:port');
  return opts;
}

const pad = (n) => String(n).padStart(2, '0');
const deviceId = (i) => 'seed-player-' + pad(i);
const username = (i) => 'miner_' + pad(i);

function makeClient(opts, fetchImpl) {
  async function call(method, path, { body, token } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    headers.Authorization = token ? 'Bearer ' + token : 'Basic ' + Buffer.from(opts.serverKey + ':').toString('base64');
    let res;
    try {
      res = await fetchImpl(opts.url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(opts.timeoutMs) });
    } catch (e) {
      throw new Error(`can't reach ${opts.url} (${e.message})`);
    }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, json, text };
  }
  return {
    auth: (id) => call('POST', '/v2/account/authenticate/device?create=true', { body: { id } }),
    rename: (token, name) => call('PUT', '/v2/account', { token, body: { username: name } }),
    // RPC bodies are JSON-encoded strings.
    submit: (token, gold) => call('POST', '/v2/rpc/season_submit', { token, body: JSON.stringify({ gold }) }),
  };
}

async function seedOne(i, opts, client, deps) {
  const out = { player: username(i), submitted: 0, failures: [] };
  const auth = await client.auth(deviceId(i));
  if (auth.status !== 200 || !auth.json || !auth.json.token) {
    out.failures.push('login: HTTP ' + auth.status + ' ' + auth.text);
    return out;
  }
  const token = auth.json.token;
  // Rename before submitting: the leaderboard record stores the username at submit time.
  const renamed = await client.rename(token, username(i));
  if (renamed.status === 409) deps.log(`${username(i)} is taken by another account; keeping the default name`);
  else if (renamed.status !== 200) out.failures.push('rename: HTTP ' + renamed.status);
  for (let s = 0; s < opts.submits; s++) {
    if (s > 0) await deps.sleep(opts.spacingMs); // spacing from the end of the previous response
    const gold = opts.min + Math.floor(deps.random() * (opts.max - opts.min + 1));
    const res = await client.submit(token, gold);
    if (res.status === 200) out.submitted++;
    else out.failures.push(`submit ${gold}: HTTP ${res.status} ${res.text}`);
  }
  return out;
}

// Runs every player with at most opts.concurrency in flight.
async function seed(opts, fetchImpl = fetch, deps = {}) {
  const d = { sleep: (ms) => new Promise((r) => setTimeout(r, ms)), random: Math.random, log: () => {}, ...deps };
  const client = makeClient(opts, fetchImpl);
  const results = [];
  let next = 1;
  let active = 0;
  let maxActive = 0;
  async function worker() {
    while (next <= opts.count) {
      const i = next++;
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        results.push(await seedOne(i, opts, client, d));
      } catch (e) {
        results.push({ player: username(i), submitted: 0, failures: [e.message] });
      } finally {
        active--;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.concurrency, opts.count) }, worker));
  results.sort((a, b) => a.player.localeCompare(b.player));
  return { players: results.length, submits: results.reduce((n, r) => n + r.submitted, 0), failures: results.flatMap((r) => r.failures.map((f) => r.player + ': ' + f)), maxActive };
}

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error('error: ' + e.message);
    return 2;
  }
  const summary = await seed(opts, fetch, { log: (m) => console.log(m) });
  console.log(`seeded ${summary.players} players, ${summary.submits} submits, ${summary.failures.length} failures`);
  for (const f of summary.failures.slice(0, 10)) console.error('  ' + f);
  return summary.failures.length > 0 ? 1 : 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}

module.exports = { parseArgs, seed, deviceId, username, DEFAULTS, main };
