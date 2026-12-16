const { test } = require('node:test');
const assert = require('node:assert/strict');
const r = require('../record_demo');

const SEGS = { start: 10, round: 100, panel: 800, wait_start: 875, wait_end: 1775, end: 2100 };

test('parseArgs defaults, overrides and errors', () => {
  const d = r.parseArgs([]);
  assert.equal(d.port, 7350);
  assert.match(d.out, /docs[/\\]demo\.gif$/);
  assert.equal(r.parseArgs(['--port', '7450', '--host', 'h']).port, 7450);
  assert.throws(() => r.parseArgs(['--port', '0']), /--port must be/);
  assert.throws(() => r.parseArgs(['--port', 'x']), /--port must be/);
  assert.throws(() => r.parseArgs(['--port']), /missing value/);
  assert.throws(() => r.parseArgs(['--nope', '1']), /unknown argument/);
});

test('msUntilAligned waits for second :02, this minute or the next', () => {
  const m = 1_800_000_000_000 - (1_800_000_000_000 % 60000); // a minute boundary
  assert.equal(r.msUntilAligned(m), 2000);
  assert.equal(r.msUntilAligned(m + 1500), 500);
  assert.equal(r.msUntilAligned(m + 2000), 0);
  assert.equal(r.msUntilAligned(m + 2001), 59999);
  assert.equal(r.msUntilAligned(m + 50000), 12000);
});

test('periodEnd is the next minute boundary in seconds', () => {
  const m = 1_800_000_000_000 - (1_800_000_000_000 % 60000);
  assert.equal(r.periodEnd(m), m / 1000 + 60);
  assert.equal(r.periodEnd(m + 59999), m / 1000 + 60);
  assert.equal(r.periodEnd(m + 60000), m / 1000 + 120);
});

test('parseSegments reads SEGMENT lines and ignores everything else', () => {
  const out = 'Godot Engine v4.7\nSEGMENT start 3 1000\nnoise SEGMENT x 1 2\nSEGMENT round 90 4000\r\nSEGMENT bad x 1\nSEGMENT round 95 4100\n';
  assert.deepEqual(r.parseSegments(out), { start: 3, round: 95 });
  assert.deepEqual(r.parseSegments(''), {});
});

test('checkSegments accepts a complete ordered set', () => {
  assert.doesNotThrow(() => r.checkSegments(SEGS, 2105));
});

test('checkSegments rejects missing, out-of-order, overlong and too-long recordings', () => {
  const { wait_end, ...missing } = SEGS;
  assert.throws(() => r.checkSegments(missing, 3000), /missing SEGMENT wait_end/);
  assert.throws(() => r.checkSegments({ ...SEGS, panel: 50 }, 3000), /SEGMENT panel \(50\) is before/);
  assert.throws(() => r.checkSegments(SEGS, 2000), /past the last video frame/);
  assert.throws(() => r.checkSegments({ ...SEGS, end: 4100 }, 4200), /more than 4000/);
});

test('chooseSpeedup targets about 5 s and never slows down', () => {
  assert.equal(r.chooseSpeedup(900), 6); // 30 s -> 5 s
  assert.equal(r.chooseSpeedup(100), 1);
  assert.equal(r.chooseSpeedup(0), 1);
  assert.equal(r.chooseSpeedup(-5), 1);
  assert.equal(r.chooseSpeedup(1000), 6.67);
});

test('editedSeconds adds the parts with the wait sped up', () => {
  // 875 frames + 900/6 + 325 = 1350 frames = 45 s
  assert.equal(r.editedSeconds(SEGS, 2105, 6), 45);
  assert.equal(r.editedSeconds(SEGS, 2000, 6), (875 + 150 + 225) / 30, 'cut at the last frame');
});

test('buildFilter trims at the segment frames and speeds up only the wait', () => {
  const f = r.buildFilter(SEGS, 6, { width: 560, gifFps: 10 });
  assert.match(f, /\[v0\]trim=start_frame=0:end_frame=875,setpts=PTS-STARTPTS\[p0\]/);
  assert.match(f, /\[v1\]trim=start_frame=875:end_frame=1775,setpts=\(PTS-STARTPTS\)\/6\[p1\]/);
  assert.match(f, /\[v2\]trim=start_frame=1775:end_frame=2100,setpts=PTS-STARTPTS\[p2\]/);
  assert.match(f, /concat=n=3:v=1:a=0,fps=10,scale=560:-1/);
  assert.match(f, /paletteuse/);
  assert.match(r.buildFilter(SEGS, 6), /fps=12,scale=640:-1/);
});

test('prepareAccount refuses a server that is not in dev mode, before deleting anything', async () => {
  const calls = [];
  const orig = global.fetch;
  global.fetch = async (url, init) => {
    calls.push(init.method + ' ' + url.replace(/^http:\/\/[^/]+/, ''));
    const reply = (status, json) => ({ status, text: async () => JSON.stringify(json) });
    if (url.includes('/authenticate/')) return reply(200, { token: 't' });
    if (url.includes('dev_set_day_offset')) return reply(400, { code: 9, message: 'dev mode is off' });
    return reply(200, {});
  };
  try {
    await assert.rejects(r.prepareAccount('http://h:1'), /not running with DEV_MODE=true .*refusing/);
  } finally {
    global.fetch = orig;
  }
  assert.deepEqual(calls, ['POST /v2/account/authenticate/device?create=true', 'POST /v2/rpc/dev_set_day_offset']);
});

test('prepareAccount in dev mode deletes, recreates and renames the account', async () => {
  const calls = [];
  const orig = global.fetch;
  global.fetch = async (url, init) => {
    calls.push(init.method + ' ' + url.replace(/^http:\/\/[^/]+/, ''));
    return { status: 200, text: async () => JSON.stringify({ token: 't', payload: '{}' }) };
  };
  try {
    await r.prepareAccount('http://h:1');
  } finally {
    global.fetch = orig;
  }
  assert.deepEqual(calls, ['POST /v2/account/authenticate/device?create=true', 'POST /v2/rpc/dev_set_day_offset', 'DELETE /v2/account', 'POST /v2/account/authenticate/device?create=true', 'PUT /v2/account']);
});
