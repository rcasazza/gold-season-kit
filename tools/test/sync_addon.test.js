const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'sync_addon.sh');

function fakeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-addon-'));
  const src = path.join(root, 'godot', 'addons', 'season_kit');
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, 'season_client.gd'), 'extends RefCounted\n');
  fs.writeFileSync(path.join(src, 'season_client.gd.uid'), 'uid://abc\n');
  return root;
}

const run = (root, ...args) => spawnSync('sh', [SCRIPT, ...args], { env: { ...process.env, SEASON_KIT_ROOT: root }, encoding: 'utf8' });
const dest = (root, f = '') => path.join(root, 'demo', 'gold_rush_lite', 'addons', 'season_kit', f);

test('copies the addon, then --check passes', () => {
  const root = fakeRoot();
  assert.equal(run(root).status, 0);
  assert.equal(fs.readFileSync(dest(root, 'season_client.gd'), 'utf8'), 'extends RefCounted\n');
  const check = run(root, '--check');
  assert.equal(check.status, 0);
  assert.match(check.stdout, /in sync/);
});

test('--check fails when the copy is missing', () => {
  const check = run(fakeRoot(), '--check');
  assert.equal(check.status, 1);
  assert.match(check.stderr, /differs/);
});

test('--check fails on an edited, extra or changed .uid file, and sync repairs it', () => {
  for (const drift of [
    (root) => fs.appendFileSync(dest(root, 'season_client.gd'), '# local edit\n'),
    (root) => fs.writeFileSync(dest(root, 'extra.gd'), ''),
    (root) => fs.writeFileSync(dest(root, 'season_client.gd.uid'), 'uid://other\n'),
  ]) {
    const root = fakeRoot();
    run(root);
    drift(root);
    assert.equal(run(root, '--check').status, 1);
    assert.equal(run(root).status, 0);
    assert.equal(run(root, '--check').status, 0);
    assert.equal(fs.existsSync(dest(root, 'extra.gd')), false, 'stale files are removed');
  }
});

test('the real demo copy is in sync with godot/addons', () => {
  const check = spawnSync('sh', [SCRIPT, '--check'], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
});
