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
const { execFileSync } = require('node:child_process');
const path = require('node:path');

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

// Seconds a Nakama JWT is valid for, from its exp and iat claims.
function lifetime(jwt) {
  const claims = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
  return claims.exp - claims.iat;
}

// The lifetimes server/local.yml sets, read from its top-level session section only.
function configuredLifetimes() {
  const yml = require('node:fs').readFileSync(path.join(__dirname, '..', 'server', 'local.yml'), 'utf8');
  const section = (/^session:[^\n]*\n((?:[ \t#][^\n]*\n|\r?\n)*)/m.exec(yml) || [])[1] || '';
  const get = (key) => Number((new RegExp(`^\\s+${key}:\\s*(\\d+)`, 'm').exec(section) || [])[1]);
  return { token: get('token_expiry_sec'), refresh: get('refresh_token_expiry_sec') };
}

test('sessions use the lifetimes in local.yml, and the refresh token outlives the session', async () => {
  const want = configuredLifetimes();
  assert.ok(want.token > 0 && want.refresh > want.token, JSON.stringify(want));
  const auth = await authenticateDevice();
  assert.equal(auth.status, 200, auth.text);
  assert.equal(lifetime(auth.json.token), want.token);
  assert.equal(lifetime(auth.json.refresh_token), want.refresh);
});

test('a refresh token gives a new working session; a bad one is rejected', async () => {
  const auth = await authenticateDevice();
  assert.equal(auth.status, 200, auth.text);
  const basic = { Authorization: 'Basic ' + Buffer.from(SERVER_KEY + ':').toString('base64') };
  const fresh = await request('POST', '/v2/account/session/refresh', { body: JSON.stringify({ token: auth.json.refresh_token }), headers: basic });
  assert.equal(fresh.status, 200, fresh.text);
  assert.equal(typeof fresh.json.token, 'string');
  const hello = await rpc('hello', fresh.json.token);
  assert.equal(hello.status, 200, hello.text);
  const bad = await request('POST', '/v2/account/session/refresh', { body: JSON.stringify({ token: auth.json.token }), headers: basic });
  assert.equal(bad.status, 401, 'a session token is not a refresh token: ' + bad.text);
  const garbage = await request('POST', '/v2/account/session/refresh', { body: JSON.stringify({ token: 'not-a-token' }), headers: basic });
  assert.equal(garbage.status, 401, garbage.text);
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

// ---------------------------------------------------------------------------
// Season end and rewards (milestone 3): T6, T7 and T10.
// ---------------------------------------------------------------------------

const NOTIFICATION_CODE = 100;

async function notificationsFor(p, rewardId) {
  // The default page size is 1, which would hide duplicates.
  const res = await request('GET', '/v2/notification?limit=100', { headers: { Authorization: 'Bearer ' + p.token } });
  assert.equal(res.status, 200, res.text);
  return (res.json.notifications || [])
    .filter((n) => n.code === NOTIFICATION_CODE)
    .map((n) => ({ ...n, content: JSON.parse(n.content) }))
    .filter((n) => n.content.reward_id === rewardId);
}

async function walletGold(p) {
  const res = await request('GET', '/v2/account', { headers: { Authorization: 'Bearer ' + p.token } });
  assert.equal(res.status, 200, res.text);
  return JSON.parse(res.json.wallet || '{}').gold || 0;
}

async function settle(input) {
  const res = await serverRpc('season_settle', JSON.stringify(input));
  assert.equal(res.status, 200, res.text);
  return res.result.results;
}

// Polls season_settle for a period until something has settled it.
async function waitSettled(leaderboardId, expiry, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    const res = await serverRpc('season_settle', JSON.stringify({ leaderboard_id: leaderboardId, expiry }));
    if (res.status === 200) {
      last = res.result.results[0];
      if (last.status === 'already_settled') return last;
    }
    await sleep(500);
  }
  assert.fail('period ' + leaderboardId + ':' + expiry + ' not settled; last: ' + JSON.stringify(last));
}

describe('season end and rewards (DEV_MODE=true)', () => {
  test('T6 and T7: the reset hook settles, rewards and notifies; claims pay exactly once', async (t) => {
    if (!requireDevMode(t)) return;
    const a = await newPlayer();
    const b = await newPlayer();
    const c = await newPlayer();
    await freshPeriod(a, { always: true });
    assert.equal((await rpc('season_submit', a.token, { gold: 10 })).status, 200);
    assert.equal((await rpc('season_submit', b.token, { gold: 5 })).status, 200);
    const before = await seasonInfo(a);
    const expiry = before.ends_at;
    const rewardId = TEST_SEASON + ':' + expiry;

    // T6: wait for the reset; the hook settles the period.
    await sleep((before.ends_at - before.server_time + 2) * 1000);
    const settled = await waitSettled(TEST_SEASON, expiry);
    assert.equal(settled.source, 'hook');

    const infoA = await seasonInfo(a);
    const infoB = await seasonInfo(b);
    assert.equal(infoA.me, null, 'new period starts at no score');
    assert.deepEqual(infoA.pending_rewards, [{ reward_id: rewardId, season_id: TEST_SEASON, ends_at: expiry, rank: 1, score: 10, gold: 500, currency: 'gold' }]);
    assert.deepEqual(infoB.pending_rewards.map((r) => [r.reward_id, r.rank, r.gold]), [[rewardId, 2, 300]]);
    assert.deepEqual((await seasonInfo(c)).pending_rewards, []);

    const notesA = await notificationsFor(a, rewardId);
    assert.equal(notesA.length, 1, JSON.stringify(notesA));
    assert.equal(notesA[0].subject, 'Season ended');
    assert.equal(notesA[0].persistent, true);
    assert.deepEqual(notesA[0].content, { reward_id: rewardId, season_id: TEST_SEASON, expiry, rank: 1, score: 10, gold: 500, currency: 'gold' });
    assert.equal((await notificationsFor(b, rewardId)).length, 1);
    assert.equal((await notificationsFor(c, rewardId)).length, 0);

    // T7: claims.
    const claimA = await rpc('season_claim', a.token, { reward_id: rewardId });
    assert.equal(claimA.status, 200, claimA.text);
    assert.deepEqual(claimA.result, { reward_id: rewardId, granted: 500, currency: 'gold', balance: 500 });
    assert.equal(await walletGold(a), 500);
    assertModuleError(await rpc('season_claim', a.token, { reward_id: rewardId }), 409, 6, 'reward already claimed');
    assert.equal(await walletGold(a), 500);
    assertModuleError(await rpc('season_claim', c.token, { reward_id: rewardId }), 404, 5, 'reward not found');
    assert.equal(await walletGold(c), 0);
    const claimB = await rpc('season_claim', b.token, { reward_id: rewardId });
    assert.equal(claimB.status, 200, claimB.text);
    assert.equal(claimB.result.balance, 300);
    assert.deepEqual((await seasonInfo(a)).pending_rewards, []);

    // A second settlement attempt changes nothing and sends no more notifications.
    assert.equal((await settle({ leaderboard_id: TEST_SEASON, expiry }))[0].status, 'already_settled');
    assert.equal((await notificationsFor(a, rewardId)).length, 1);
    assert.equal(await walletGold(a), 500);
  });

  test('T7b: malformed and unknown reward ids', async (t) => {
    if (!requireDevMode(t)) return;
    const e = await newPlayer();
    assertModuleError(await rpc('season_claim', e.token, { reward_id: 'nope' }), 400, 3, 'reward_id must look like <season_id>:<end_time>');
    assertModuleError(await rpc('season_claim', e.token, {}), 400, 3, 'reward_id must look like <season_id>:<end_time>');
    assertModuleError(await rpc('season_claim', e.token, { reward_id: TEST_SEASON + ':1' }), 404, 5, 'reward not found');
  });

  test('season_settle rejects bad input', async (t) => {
    if (!requireDevMode(t)) return;
    const info = await seasonInfo(player);
    assertModuleError(await serverRpc('season_settle', JSON.stringify({ leaderboard_id: TEST_SEASON, expiry: info.ends_at })), 400, 3,
      'expiry must be the end time of a finished period of ' + TEST_SEASON);
    assertModuleError(await serverRpc('season_settle', JSON.stringify({ leaderboard_id: 'other', expiry: 1 })), 400, 3,
      'leaderboard_id must be one of: ' + WEEKLY_SEASON + ', ' + TEST_SEASON);
  });

  // Stops Nakama across a reset, so the hook never fires; the startup check must settle it.
  // Needs Docker access: run with E2E_DOCKER=1 from the repository.
  test('T10: a season that ends while the server is down is settled at startup', { timeout: 240000 }, async (t) => {
    if (!requireDevMode(t)) return;
    if (process.env.E2E_DOCKER !== '1') return t.skip('set E2E_DOCKER=1 to let the test stop and start Nakama');
    const compose = (...args) => execFileSync('docker', ['compose', ...args], { cwd: path.join(__dirname, '..'), stdio: 'pipe' });

    const d = await newPlayer();
    await freshPeriod(d, { always: true });
    assert.equal((await rpc('season_submit', d.token, { gold: 10 })).status, 200);
    const info = await seasonInfo(d);
    const expiry = info.ends_at;
    const rewardId = TEST_SEASON + ':' + expiry;
    // Server clock = local clock + offset.
    const offsetMs = info.server_time * 1000 - Date.now();
    const serverNowMs = () => Date.now() + offsetMs;

    await sleep(expiry * 1000 - 15000 - serverNowMs());
    compose('stop', 'nakama');
    try {
      assert.ok(serverNowMs() < expiry * 1000 - 2000, 'Nakama must be down before the reset');
      await sleep(expiry * 1000 + 2000 - serverNowMs());
    } finally {
      // Always bring Nakama back, so a failure here does not break every later test.
      compose('start', 'nakama');
      await waitForServer();
    }
    assert.ok(serverNowMs() < (expiry + 50) * 1000, 'Nakama must start within the next period for the startup check to cover it');

    const result = (await settle({ leaderboard_id: TEST_SEASON, expiry }))[0];
    assert.deepEqual(result, { leaderboard_id: TEST_SEASON, expiry, status: 'already_settled', source: 'startup' });
    assert.equal((await settle({ leaderboard_id: TEST_SEASON, expiry }))[0].status, 'already_settled');
    assert.deepEqual((await seasonInfo(d)).pending_rewards.map((r) => [r.reward_id, r.gold]), [[rewardId, 500]]);
    assert.equal((await notificationsFor(d, rewardId)).length, 1);
  });
});

describe('season (any mode)', () => {
  test('season_settle is refused for players', async () => {
    assertModuleError(await rpc('season_settle', player.token, {}), 403, 7, 'season_settle is server-only');
  });

  test('server calls (http_key) to player RPCs are refused', async () => {
    for (const id of ['season_submit', 'season_info', 'season_claim', 'daily_status', 'daily_claim']) {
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

// ---------------------------------------------------------------------------
// Daily rewards (milestone 4): T9.
// ---------------------------------------------------------------------------

const DAILY_REWARDS = [10, 15, 20, 25, 30, 40, 100];

async function dailyStatus(p) {
  const res = await rpc('daily_status', p.token);
  assert.equal(res.status, 200, res.text);
  return res.result;
}

async function setDayOffset(p, days, extra = {}) {
  const res = await rpc('dev_set_day_offset', p.token, { days, ...extra });
  assert.equal(res.status, 200, res.text);
  return res.result;
}

// Offsets are relative to the real UTC date, so keep T9 away from UTC midnight.
async function awayFromMidnight(p) {
  const s = await dailyStatus(p);
  const sinceMidnight = s.server_time % 86400;
  if (sinceMidnight > 86400 - 60) {
    await sleep((86400 - sinceMidnight + 5) * 1000); // wait until just past midnight
  } else if (sinceMidnight < 5) {
    await sleep((5 - sinceMidnight) * 1000);
  }
}

describe('daily rewards (DEV_MODE=true)', () => {
  test('T9: streak days, same-day rejection, missed day reset, day 7 to day 8', async (t) => {
    if (!requireDevMode(t)) return;
    const p = await newPlayer();
    await awayFromMidnight(p);

    const s0 = await dailyStatus(p);
    assert.equal(s0.can_claim, true);
    assert.equal(s0.streak, 0);
    assert.equal(s0.next_reward, 10);
    assert.deepEqual(s0.rewards, DAILY_REWARDS);
    assert.equal(s0.offset_days, 0);

    const steps = [
      [0, 10, 1], [0, null], [1, 15, 2], [4, 10, 1],
      [5, 15, 2], [6, 20, 3], [7, 25, 4], [8, 30, 5], [9, 40, 6], [10, 100, 7], [11, 10, 1],
    ];
    let total = 0;
    for (const [days, gold, streak] of steps) {
      await setDayOffset(p, days);
      const res = await rpc('daily_claim', p.token);
      if (gold === null) {
        assertModuleError(res, 409, 6, 'daily reward already claimed today');
        continue;
      }
      assert.equal(res.status, 200, 'offset ' + days + ': ' + res.text);
      total += gold;
      assert.equal(res.result.granted, gold, 'offset ' + days);
      assert.equal(res.result.streak, streak, 'offset ' + days);
      assert.equal(res.result.balance, total, 'offset ' + days);
    }
    assert.equal(await walletGold(p), 275);

    const after = await dailyStatus(p);
    assert.equal(after.can_claim, false);
    assert.equal(after.claimed_today, true);
    assert.equal(after.streak, 1);
    assert.equal(after.next_streak, 2);
    assert.equal(after.next_reward, 15);
    assert.equal(after.offset_days, 11);
    assert.ok(after.next_claim_at > after.server_time && after.next_claim_at - after.server_time <= 86400);
    assert.equal(after.streak_expires_at - after.next_claim_at, 86400);

    // A lower offset is a clock moving back: no second payout.
    await setDayOffset(p, 3);
    assertModuleError(await rpc('daily_claim', p.token), 409, 6, 'daily reward already claimed today');
    assert.equal(await walletGold(p), 275);

    // reset_state starts over.
    assert.equal((await setDayOffset(p, 0, { reset_state: true })).reset_state, true);
    assert.equal((await dailyStatus(p)).streak, 0);
  });

  test('five parallel claims pay once (first claim and a later day)', async (t) => {
    if (!requireDevMode(t)) return;
    const p = await newPlayer();
    await awayFromMidnight(p);
    for (const [days, expected] of [[0, 10], [1, 25]]) {
      await setDayOffset(p, days);
      const results = await Promise.all(Array.from({ length: 5 }, () => rpc('daily_claim', p.token)));
      const ok = results.filter((r) => r.status === 200);
      assert.equal(ok.length, 1, results.map((r) => r.status + ' ' + r.text).join('\n'));
      for (const r of results.filter((x) => x.status !== 200)) assertModuleError(r, 409, 6, 'daily reward already claimed today');
      assert.equal(await walletGold(p), expected);
    }
  });

  test('clients cannot write their daily state directly', async (t) => {
    if (!requireDevMode(t)) return;
    const p = await newPlayer();
    await setDayOffset(p, 0);
    assert.equal((await rpc('daily_claim', p.token)).status, 200);
    const forged = JSON.stringify({ last_day: '2000-01-01', streak: 6 });
    const res = await request('PUT', '/v2/storage', {
      headers: { Authorization: 'Bearer ' + p.token },
      body: JSON.stringify({ objects: [{ collection: 'daily', key: 'state', value: forged }] }),
    });
    assert.notEqual(res.status, 200, res.text);
    const status = await dailyStatus(p);
    assert.equal(status.claimed_today, true);
    assert.equal(status.streak, 1);
  });

  test('reset_state works for a player who never claimed', async (t) => {
    if (!requireDevMode(t)) return;
    const p = await newPlayer();
    assert.deepEqual(await setDayOffset(p, 0, { reset_state: true }), { days: 0, today: (await dailyStatus(p)).today, reset_state: true });
  });

  test('dev_set_day_offset rejects bad input', async (t) => {
    if (!requireDevMode(t)) return;
    assertModuleError(await rpc('dev_set_day_offset', player.token, { days: 401 }), 400, 3, 'days must be an integer from -31 to 400');
    assertModuleError(await rpc('dev_set_day_offset', player.token, { days: '1' }), 400, 3, 'days must be an integer from -31 to 400');
    assertModuleError(await rpc('dev_set_day_offset', player.token, { days: 1, x: 1 }), 400, 3, 'unknown field: x');
  });
});

describe('daily rewards (any mode)', () => {
  test('daily_claim pays day 1 on the real date for a new player', async () => {
    const p = await newPlayer();
    await awayFromMidnight(p);
    const res = await rpc('daily_claim', p.token);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.result.granted, 10);
    assert.equal(res.result.today, new Date((await dailyStatus(p)).server_time * 1000).toISOString().slice(0, 10));
    assertModuleError(await rpc('daily_claim', p.token), 409, 6, 'daily reward already claimed today');
  });

  test('dev_set_day_offset is refused when DEV_MODE is off', async (t) => {
    if (DEV_MODE) return t.skip('runs with DEV_MODE=false');
    assertModuleError(await rpc('dev_set_day_offset', player.token, { days: 1 }), 403, 7, 'dev mode is off');
  });
});

describe('storage guards (any mode)', () => {
  const PROTECTED = ['season_rewards', 'season_claims', 'season_results', 'season_retry', 'season_ratelimit', 'daily', 'daily_dev'];
  const write = (p, objects) => request('PUT', '/v2/storage', { headers: { Authorization: 'Bearer ' + p.token }, body: JSON.stringify({ objects }) });
  const remove = (p, objectIds) => request('PUT', '/v2/storage/delete', { headers: { Authorization: 'Bearer ' + p.token }, body: JSON.stringify({ object_ids: objectIds }) });
  const listOwn = (p, collection) => request('GET', '/v2/storage/' + collection + '?user_id=' + p.userId + '&limit=10', { headers: { Authorization: 'Bearer ' + p.token } });

  test('a player cannot create objects in any kit collection, so a forged reward cannot be claimed', async () => {
    const p = await newPlayer();
    const key = 'gold_season_v1:1797206400';
    const forged = JSON.stringify({ reward_id: key, season_id: 'gold_season_v1', ends_at: 1797206400, rank: 1, score: 1, gold: 1000000, currency: 'gold' });
    for (const collection of PROTECTED) {
      const res = await write(p, [{ collection, key: collection === 'daily' ? 'state' : key, value: forged, permission_read: 1, permission_write: 0 }]);
      assert.equal(res.status, 403, collection + ': ' + res.text);
      assert.match(res.json.message, new RegExp(collection + ' is written by the server only'));
      const list = await listOwn(p, collection);
      assert.equal(list.status, 200, list.text);
      assert.deepEqual(list.json.objects || [], [], collection + ' must stay empty');
    }
    const claim = await rpc('season_claim', p.token, { reward_id: key });
    assertModuleError(claim, 404, 5, 'reward not found');
    const account = await request('GET', '/v2/account', { headers: { Authorization: 'Bearer ' + p.token } });
    assert.equal(JSON.parse(account.json.wallet || '{}').gold || 0, 0);
  });

  test('a forged streak cannot be planted before the first daily claim', async () => {
    const p = await newPlayer();
    const res = await write(p, [{ collection: 'daily', key: 'state', value: JSON.stringify({ last_day: '2000-01-01', streak: 6 }) }]);
    assert.equal(res.status, 403, res.text);
    const claim = await rpc('daily_claim', p.token);
    assert.equal(claim.status, 200, claim.text);
    assert.equal(claim.result.streak, 1);
  });

  test('one protected object refuses the whole write, and players cannot delete kit objects', async () => {
    const p = await newPlayer();
    const mixed = await write(p, [
      { collection: 'my_game', key: 'save', value: '{"level":3}' },
      { collection: 'season_rewards', key: 'x:1', value: '{"gold":5}' },
    ]);
    assert.equal(mixed.status, 403, mixed.text);
    assert.deepEqual((await listOwn(p, 'my_game')).json.objects || [], []);
    assert.equal((await rpc('daily_claim', p.token)).status, 200);
    const del = await remove(p, [{ collection: 'daily', key: 'state' }]);
    assert.equal(del.status, 403, del.text);
    const status = await rpc('daily_status', p.token);
    assert.equal(status.result.claimed_today, true);
  });

  test("the game's own collections still work", async () => {
    const p = await newPlayer();
    const res = await write(p, [{ collection: 'my_game', key: 'save', value: '{"level":3}' }]);
    assert.equal(res.status, 200, res.text);
    assert.equal((await remove(p, [{ collection: 'my_game', key: 'save' }])).status, 200);
  });
});
