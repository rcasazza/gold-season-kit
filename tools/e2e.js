#!/usr/bin/env node
// Acceptance tests against a running stack (docker compose up). No dependencies:
// Node's built-in test runner and fetch.
//   node --test tools/e2e.js       (or: node tools/e2e.js)
// Settings come from the same variables as docker-compose.yml, with the same defaults.
// Dev mode is read from the server (the hello RPC), so the runner always matches the stack.
'use strict';

const { test, before, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const BASE = process.env.NAKAMA_URL || 'http://127.0.0.1:7350';
const SERVER_KEY = process.env.NAKAMA_SERVER_KEY || 'defaultkey';
const HTTP_KEY = process.env.NAKAMA_HTTP_KEY || 'defaulthttpkey';
const KIT_VERSION = require('../server/package.json').version;
let DEV_MODE = null; // set in before() from the server

async function request(method, path, { body, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : body,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

async function waitForServer(timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + '/healthcheck');
      if (res.ok) return;
      lastError = new Error('healthcheck status ' + res.status);
    } catch (e) {
      lastError = e;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('Nakama not reachable at ' + BASE + ': ' + (lastError && lastError.message));
}

async function authenticateDevice(deviceId = 'e2e-' + crypto.randomUUID()) {
  const basic = Buffer.from(SERVER_KEY + ':').toString('base64');
  const res = await request('POST', '/v2/account/authenticate/device?create=true', {
    body: JSON.stringify({ id: deviceId }),
    headers: { Authorization: 'Basic ' + basic },
  });
  return { ...res, deviceId };
}

// Player RPC call. Without `unwrap`, Nakama requires the body to be a JSON-encoded
// string and wraps the result as {"payload": "<string>"}.
async function rpc(id, token, input) {
  const body = input === undefined ? undefined : JSON.stringify(typeof input === 'string' ? input : JSON.stringify(input));
  const res = await request('POST', '/v2/rpc/' + id, { body, headers: { Authorization: 'Bearer ' + token } });
  if (res.status === 200 && res.json && typeof res.json.payload === 'string') {
    res.result = JSON.parse(res.json.payload);
  }
  return res;
}

// Server-to-server RPC call with the http key and a raw (unwrapped) body.
async function serverRpc(id, rawBody, key = HTTP_KEY) {
  const qs = '?http_key=' + encodeURIComponent(key) + '&unwrap';
  const res = await request('POST', '/v2/rpc/' + id + qs, { body: rawBody });
  if (res.status === 200) res.result = res.json;
  return res;
}

function assertModuleError(res, status, code, message) {
  assert.equal(res.status, status, 'HTTP status; body: ' + res.text);
  assert.ok(res.json, 'expected a JSON error body; got: ' + res.text);
  assert.equal(res.json.code, code, 'error code; body: ' + res.text);
  assert.equal(res.json.message, message, 'error message must come from the module; body: ' + res.text);
}

let player;

before(async () => {
  await waitForServer();
  const auth = await authenticateDevice();
  assert.equal(auth.status, 200, auth.text);
  const account = await request('GET', '/v2/account', { headers: { Authorization: 'Bearer ' + auth.json.token } });
  assert.equal(account.status, 200, account.text);
  player = { token: auth.json.token, userId: account.json.user.id };
  const hello = await rpc('hello', player.token);
  assert.equal(hello.status, 200, hello.text);
  DEV_MODE = hello.result.dev_mode;
  assert.equal(typeof DEV_MODE, 'boolean');
  console.log('# server dev mode: ' + (DEV_MODE ? 'on' : 'off'));
});

test('device auth creates an account and returns a session token', async () => {
  const auth = await authenticateDevice();
  assert.equal(auth.status, 200, auth.text);
  assert.equal(typeof auth.json.token, 'string');
  assert.equal(auth.json.created, true);
});

test('hello with a session and no body answers with the caller and dev mode', async () => {
  const res = await rpc('hello', player.token);
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.result, { message: 'hello player', user_id: player.userId, dev_mode: DEV_MODE, kit_version: KIT_VERSION });
});

test('hello with a name', async () => {
  const res = await rpc('hello', player.token, { name: 'Ada' });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.result.message, 'hello Ada');
});

test('RPC ids are case-insensitive (Nakama lowercases them)', async () => {
  const res = await rpc('HeLLo', player.token, { name: 'Ada' });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.result.message, 'hello Ada');
});

test('hello rejects a non-string name with the module error', async () => {
  assertModuleError(await rpc('hello', player.token, { name: 5 }), 400, 3, 'name must be a string');
});

test('hello rejects an unknown field', async () => {
  assertModuleError(await rpc('hello', player.token, { nme: 'Ada' }), 400, 3, 'unknown field: nme');
});

test('hello rejects a payload over 4096 characters', async () => {
  const big = JSON.stringify({ name: 'x'.repeat(4100) });
  assertModuleError(await rpc('hello', player.token, big), 400, 3, 'payload too large');
});

test('hello rejects invalid JSON inside a string-encoded body', async () => {
  assertModuleError(await rpc('hello', player.token, '{name:'), 400, 3, 'payload must be valid JSON');
});

test('hello with no credentials is rejected by Nakama', async () => {
  const res = await request('POST', '/v2/rpc/hello', { body: '""' });
  assert.equal(res.status, 401, res.text);
  assert.equal(res.json.code, 16);
});

test('hello with a malformed bearer token is rejected', async () => {
  const res = await rpc('hello', 'not-a-token');
  assert.equal(res.status, 401, res.text);
});

test('hello with a tampered token signature is rejected', async () => {
  const parts = player.token.split('.');
  const sig = parts[2];
  parts[2] = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
  const res = await rpc('hello', parts.join('.'));
  assert.equal(res.status, 401, res.text);
});

test('hello via http_key and unwrap answers with no user', async () => {
  const res = await serverRpc('hello', JSON.stringify({ name: 'server' }));
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.result, { message: 'hello server', user_id: null, dev_mode: DEV_MODE, kit_version: KIT_VERSION });
});

test('hello via http_key with an empty body', async () => {
  const res = await serverRpc('hello', '');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.result.message, 'hello player');
});

test('hello via http_key with invalid JSON is rejected by the module', async () => {
  assertModuleError(await serverRpc('hello', '{bad'), 400, 3, 'payload must be valid JSON');
});

test('a wrong http_key is rejected', async () => {
  const res = await serverRpc('hello', '{}', 'wrong-key');
  assert.equal(res.status, 401, res.text);
  assert.equal(res.json.code, 16);
});

test('an unknown RPC id is not found', async () => {
  const res = await rpc('does_not_exist', player.token);
  assert.equal(res.status, 404, res.text);
  assert.equal(res.json.code, 5);
});

// ---------------------------------------------------------------------------
// Season leaderboard (milestone 2): acceptance tests T1 to T5.
// The per-minute test season needs DEV_MODE=true; with it off, only the weekly
// schedule check runs.
// ---------------------------------------------------------------------------

const TEST_SEASON = 'gold_season_test_v1';
const WEEKLY_SEASON = 'gold_season_v1';
const GOLD_MESSAGE = 'gold must be an integer from 1 to 50';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function newPlayer() {
  const auth = await authenticateDevice();
  assert.equal(auth.status, 200, auth.text);
  const account = await request('GET', '/v2/account', { headers: { Authorization: 'Bearer ' + auth.json.token } });
  return { token: auth.json.token, userId: account.json.user.id };
}

async function seasonInfo(p) {
  const res = await rpc('season_info', p.token);
  assert.equal(res.status, 200, res.text);
  return res.result;
}

// The test season resets every minute. Wait for the next period to start when `always`
// is set (the test needs an empty board) or fewer than `minSeconds` remain.
async function freshPeriod(p, { always = false, minSeconds = 10 } = {}) {
  const info = await seasonInfo(p);
  const remaining = info.ends_at - info.server_time;
  if (always || remaining < minSeconds) {
    await sleep((remaining + 1) * 1000);
  }
}

// Skips a test unless the server runs with DEV_MODE=true. Checked inside each test
// because the mode is only known after before() has asked the server.
function requireDevMode(t) {
  if (!DEV_MODE) {
    t.skip('needs the stack started with DEV_MODE=true');
    return false;
  }
  return true;
}

describe('season (DEV_MODE=true)', () => {
  test('T1 to T3: ranks, season_info, and no direct client writes', async (t) => {
    if (!requireDevMode(t)) return;
    const a = await newPlayer();
    const b = await newPlayer();
    await freshPeriod(a, { always: true });

    const subA = await rpc('season_submit', a.token, { gold: 10 });
    const subB = await rpc('season_submit', b.token, { gold: 5 });
    assert.equal(subA.status, 200, subA.text);
    assert.equal(subB.status, 200, subB.text);
    assert.deepEqual({ score: subA.result.score, rank: subA.result.rank, season_id: subA.result.season_id }, { score: 10, rank: 1, season_id: TEST_SEASON });
    assert.deepEqual({ score: subB.result.score, rank: subB.result.rank }, { score: 5, rank: 2 });

    const info = await seasonInfo(a);
    assert.equal(info.season_id, TEST_SEASON);
    assert.deepEqual(info.me, { rank: 1, score: 10 });
    assert.deepEqual(info.top, [
      { rank: 1, user_id: a.userId, username: info.top[0].username, score: 10 },
      { rank: 2, user_id: b.userId, username: info.top[1].username, score: 5 },
    ]);
    assert.equal(typeof info.top[0].username, 'string');
    assert.deepEqual(info.pending_rewards, []);
    assert.equal(subA.result.ends_at, info.ends_at, 'submit and info agree on the period');

    // T3: the REST leaderboard write is refused because the leaderboard is authoritative.
    const direct = await request('POST', '/v2/leaderboard/' + TEST_SEASON, {
      body: JSON.stringify({ score: '1000' }),
      headers: { Authorization: 'Bearer ' + a.token },
    });
    assert.equal(direct.status, 403, direct.text);
    assert.equal(direct.json.code, 7);
    assert.equal(direct.json.message, 'Leaderboard only allows authoritative score submissions.');
    assert.deepEqual((await seasonInfo(a)).me, { rank: 1, score: 10 });
  });

  test('season_info period times are consistent', async (t) => {
    if (!requireDevMode(t)) return;
    const info = await seasonInfo(player);
    assert.ok(info.starts_at <= info.server_time, JSON.stringify(info));
    assert.ok(info.server_time < info.ends_at, JSON.stringify(info));
    assert.equal(info.ends_at - info.starts_at, 60);
    assert.equal(info.ends_at % 60, 0);
  });

  test('T4: invalid gold is rejected and leaves the score unchanged', async (t) => {
    if (!requireDevMode(t)) return;
    const c = await newPlayer();
    await freshPeriod(c);
    const ok = await rpc('season_submit', c.token, { gold: 10 });
    assert.equal(ok.status, 200, ok.text);
    // Sent right after a valid submit: validation must answer before the rate limit.
    for (const gold of [0, -1, 51, 2.5, '5', null, true]) {
      assertModuleError(await rpc('season_submit', c.token, { gold }), 400, 3, GOLD_MESSAGE);
    }
    assertModuleError(await rpc('season_submit', c.token, {}), 400, 3, GOLD_MESSAGE);
    assertModuleError(await rpc('season_submit', c.token), 400, 3, GOLD_MESSAGE);
    assertModuleError(await rpc('season_submit', c.token, { gold: 5, bonus: 1 }), 400, 3, 'unknown field: bonus');
    assertModuleError(await rpc('season_submit', c.token, '[5]'), 400, 3, 'payload must be a JSON object');
    assert.deepEqual((await seasonInfo(c)).me.score, 10);
  });

  test('T5: a second submit within 1 second is rejected; after 1 second it works', async (t) => {
    if (!requireDevMode(t)) return;
    const d = await newPlayer();
    await freshPeriod(d);
    const first = await rpc('season_submit', d.token, { gold: 5 });
    assert.equal(first.status, 200, first.text);
    assertModuleError(await rpc('season_submit', d.token, { gold: 5 }), 429, 8, 'wait before submitting again');
    assert.equal((await seasonInfo(d)).me.score, 5);
    await sleep(1100);
    const later = await rpc('season_submit', d.token, { gold: 5 });
    assert.equal(later.status, 200, later.text);
    assert.equal(later.result.score, 10);
  });

  test('T5b: five parallel submits from one player score once', async (t) => {
    if (!requireDevMode(t)) return;
    const e = await newPlayer();
    await freshPeriod(e);
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => rpc('season_submit', e.token, { gold: 5 })));
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 429, 429, 429, 429], results.map((r) => r.text).join('\n'));
    for (const r of results.filter((x) => x.status === 429)) {
      assert.equal(r.json.code, 8);
    }
    assert.equal((await seasonInfo(e)).me.score, 5);
  });
});

describe('season (any mode)', () => {
  test('server calls (http_key) to player RPCs are refused', async () => {
    for (const id of ['season_submit', 'season_info']) {
      assertModuleError(await serverRpc(id, '{"gold":5}'), 403, 7, 'a player session is required');
    }
  });

  test('season_info for a player with no score this period', async () => {
    const f = await newPlayer();
    const info = await seasonInfo(f);
    assert.equal(info.me, null);
    assert.ok(Array.isArray(info.top) && info.top.length <= 20);
  });

  test('weekly season ends at the next Monday 00:00 UTC', async (t) => {
    if (DEV_MODE) return t.skip('runs with DEV_MODE=false');
    const info = await seasonInfo(player);
    assert.equal(info.season_id, WEEKLY_SEASON);
    const end = new Date(info.ends_at * 1000);
    assert.equal(end.getUTCDay(), 1);
    assert.equal(end.getUTCHours() + end.getUTCMinutes() + end.getUTCSeconds(), 0);
    assert.ok(info.ends_at - info.server_time <= 7 * 86400 && info.ends_at > info.server_time);
    assert.equal(info.ends_at - info.starts_at, 7 * 86400);
  });
});
