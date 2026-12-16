const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs, seed, deviceId, username, main } = require('../seed_players');

// A fake Nakama REST API recording calls and their order.
function fakeServer({ failAuth = new Set(), takenNames = new Set(), failSubmit = () => false, delayMs = 0 } = {}) {
  const calls = [];
  let active = 0;
  let maxActive = 0;
  const fetchImpl = async (url, init) => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, delayMs));
    active--;
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const body = init.body ? JSON.parse(init.body) : null;
    const auth = init.headers.Authorization;
    calls.push({ method: init.method, path, body, auth, t: Date.now() });
    const reply = (status, json) => ({ status, text: async () => (json === undefined ? '' : JSON.stringify(json)) });
    if (path.startsWith('/v2/account/authenticate/device')) {
      if (failAuth.has(body.id)) return reply(401, { code: 16, message: 'bad key' });
      return reply(200, { token: 'tok-' + body.id });
    }
    if (path === '/v2/account' && init.method === 'PUT') return takenNames.has(body.username) ? reply(409, { code: 6, message: 'Username is already in use.' }) : reply(200, {});
    if (path === '/v2/rpc/season_submit') {
      const gold = JSON.parse(body).gold;
      return failSubmit(gold) ? reply(429, { code: 8, message: 'too many submits, wait 1 second' }) : reply(200, { payload: JSON.stringify({ score: gold }) });
    }
    return reply(404, {});
  };
  return { fetchImpl, calls, maxActive: () => maxActive };
}

const noSleep = { sleep: async () => {}, random: () => 0.5 };

test('parseArgs defaults and overrides', () => {
  assert.deepEqual(parseArgs([]), { count: 30, submits: 1, min: 1, max: 50, url: 'http://127.0.0.1:7350', serverKey: 'defaultkey', concurrency: 5, spacingMs: 1100, timeoutMs: 10000 });
  const o = parseArgs(['--count', '5', '--submits', '3', '--min', '1', '--max', '15', '--url', 'http://127.0.0.1:7450', '--server-key', 'k']);
  assert.equal(o.count, 5);
  assert.equal(o.submits, 3);
  assert.equal(o.max, 15);
  assert.equal(o.url, 'http://127.0.0.1:7450');
  assert.equal(o.serverKey, 'k');
  assert.equal(parseArgs([]).count, 30);
});

test('parseArgs rejects bad input', () => {
  for (const [args, msg] of [
    [['--count', '0'], /--count must be an integer from 1 to 99/],
    [['--count', '100'], /--count/],
    [['--count', '2.5'], /--count/],
    [['--submits', '21'], /--submits/],
    [['--min', '0'], /--min/],
    [['--max', '51'], /--max/],
    [['--min', '20', '--max', '10'], /--min must not exceed --max/],
    [['--url', 'localhost:7350'], /--url must look like/],
    [['--url', 'http://h:1/path'], /--url/],
    [['--bogus', '1'], /unknown argument: --bogus/],
    [['--count'], /missing value for --count/],
  ]) {
    assert.throws(() => parseArgs(args), msg, args.join(' '));
  }
});

test('device ids are valid for Nakama (10 to 128 chars) and names are padded', () => {
  assert.equal(deviceId(1), 'seed-player-01');
  assert.ok(deviceId(1).length >= 10);
  assert.equal(username(30), 'miner_30');
});

test('seeds every player: login with the server key, rename, then submit', async () => {
  const srv = fakeServer();
  const summary = await seed({ ...parseArgs(['--count', '3']), serverKey: 'k' }, srv.fetchImpl, noSleep);
  assert.deepEqual({ players: summary.players, submits: summary.submits, failures: summary.failures }, { players: 3, submits: 3, failures: [] });
  const forOne = srv.calls.filter((c) => c.auth === 'Bearer tok-seed-player-02' || (c.body && c.body.id === 'seed-player-02'));
  assert.deepEqual(forOne.map((c) => c.path), ['/v2/account/authenticate/device?create=true', '/v2/account', '/v2/rpc/season_submit']);
  assert.equal(forOne[0].auth, 'Basic ' + Buffer.from('k:').toString('base64'));
  assert.deepEqual(forOne[1].body, { username: 'miner_02' });
});

test('gold stays within --min and --max', async () => {
  for (const r of [0, 0.999999]) {
    const srv = fakeServer();
    await seed(parseArgs(['--count', '1', '--min', '3', '--max', '7']), srv.fetchImpl, { ...noSleep, random: () => r });
    assert.equal(JSON.parse(srv.calls.at(-1).body).gold, r === 0 ? 3 : 7);
  }
});

test('several submits per player are spaced from the end of the previous response', async () => {
  const srv = fakeServer();
  const sleeps = [];
  const summary = await seed(parseArgs(['--count', '2', '--submits', '3']), srv.fetchImpl, { ...noSleep, sleep: async (ms) => sleeps.push(ms) });
  assert.equal(summary.submits, 6);
  assert.deepEqual(sleeps, [1100, 1100, 1100, 1100]); // 2 per player, none before the first submit
});

test('at most 5 players run at once', async () => {
  const srv = fakeServer({ delayMs: 5 });
  const summary = await seed(parseArgs(['--count', '12']), srv.fetchImpl, noSleep);
  assert.equal(summary.players, 12);
  assert.ok(summary.maxActive <= 5, 'maxActive ' + summary.maxActive);
  assert.ok(srv.maxActive() <= 5);
});

test('a taken username is logged and seeding continues', async () => {
  const srv = fakeServer({ takenNames: new Set(['miner_01']) });
  const logs = [];
  const summary = await seed(parseArgs(['--count', '2']), srv.fetchImpl, { ...noSleep, log: (m) => logs.push(m) });
  assert.equal(summary.submits, 2);
  assert.deepEqual(summary.failures, []);
  assert.match(logs[0], /miner_01 is taken/);
});

test('failed logins and submits are reported and counted', async () => {
  const srv = fakeServer({ failAuth: new Set(['seed-player-01']), failSubmit: (g) => g === 26 });
  const summary = await seed(parseArgs(['--count', '2']), srv.fetchImpl, noSleep);
  assert.equal(summary.submits, 0);
  assert.equal(summary.failures.length, 2);
  assert.match(summary.failures[0], /miner_01: login: HTTP 401/);
  assert.match(summary.failures[1], /miner_02: submit 26: HTTP 429/);
});

test('an unreachable server is a clear failure, not a crash', async () => {
  const summary = await seed(parseArgs(['--count', '2']), async () => { throw new Error('ECONNREFUSED'); }, noSleep);
  assert.equal(summary.players, 2);
  assert.match(summary.failures[0], /can't reach http:\/\/127.0.0.1:7350 \(ECONNREFUSED\)/);
});

test('main exits 2 on bad arguments', async () => {
  const errors = [];
  const orig = console.error;
  console.error = (m) => errors.push(m);
  try {
    assert.equal(await main(['--count', 'x']), 2);
  } finally {
    console.error = orig;
  }
  assert.match(errors[0], /--count must be/);
});
