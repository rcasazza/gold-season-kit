const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'package_addon.sh');
const REPO = path.join(__dirname, '..', '..');

function fakeRoot(cfg = '[plugin]\nversion="1.2.3"\n') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'package-addon-'));
  const src = path.join(root, 'godot', 'addons', 'season_kit');
  fs.mkdirSync(src, { recursive: true });
  if (cfg !== null) fs.writeFileSync(path.join(src, 'plugin.cfg'), cfg);
  fs.writeFileSync(path.join(src, 'season_client.gd'), 'extends RefCounted\n');
  fs.writeFileSync(path.join(src, '.DS_Store'), 'junk');
  fs.writeFileSync(path.join(src, 'LICENSE'), 'Apache');
  fs.writeFileSync(path.join(src, 'NOTICE'), 'notice');
  // A fetched dependency next to it must never be packaged.
  fs.mkdirSync(path.join(root, 'godot', 'addons', 'com.heroiclabs.nakama'), { recursive: true });
  fs.writeFileSync(path.join(root, 'godot', 'addons', 'com.heroiclabs.nakama', 'Nakama.gd'), 'x');
  return root;
}

const run = (root) => spawnSync('sh', [SCRIPT], { env: { ...process.env, SEASON_KIT_ROOT: root }, encoding: 'utf8' });
const list = (zip) => spawnSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).sort();

test('builds dist/season_kit-v<version>.zip with addons/ as the only top-level entry', () => {
  const root = fakeRoot();
  const r = run(root);
  assert.equal(r.status, 0, r.stderr);
  const zip = path.join(root, 'dist', 'season_kit-v1.2.3.zip');
  assert.equal(r.stdout.trim(), zip);
  assert.deepEqual(list(zip), ['addons/', 'addons/season_kit/', 'addons/season_kit/LICENSE', 'addons/season_kit/NOTICE', 'addons/season_kit/plugin.cfg', 'addons/season_kit/season_client.gd']);
  assert.deepEqual([...new Set(list(zip).map((n) => n.split('/')[0]))], ['addons']);
});

test('rebuilding replaces the old zip instead of adding to it', () => {
  const root = fakeRoot();
  run(root);
  fs.rmSync(path.join(root, 'godot', 'addons', 'season_kit', 'season_client.gd'));
  assert.equal(run(root).status, 0);
  assert.ok(!list(path.join(root, 'dist', 'season_kit-v1.2.3.zip')).includes('addons/season_kit/season_client.gd'));
});

test('fails without plugin.cfg or without a version in it', () => {
  const none = run(fakeRoot(null));
  assert.equal(none.status, 1);
  assert.match(none.stderr, /plugin\.cfg not found/);
  const noVersion = run(fakeRoot('[plugin]\nname="x"\n'));
  assert.equal(noVersion.status, 1);
  assert.match(noVersion.stderr, /no version/);
});

for (const f of ['LICENSE', 'NOTICE']) {
  test(`fails when the addon's ${f} is missing`, () => {
    const root = fakeRoot();
    fs.rmSync(path.join(root, 'godot', 'addons', 'season_kit', f));
    const r = run(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`${f} is missing`));
    assert.ok(!fs.existsSync(path.join(root, 'dist', 'season_kit-v1.2.3.zip')));
  });
}

test('the real addon packages with its version', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'package-real-'));
  fs.cpSync(path.join(REPO, 'godot', 'addons', 'season_kit'), path.join(tmp, 'godot', 'addons', 'season_kit'), { recursive: true });
  const r = run(tmp);
  assert.equal(r.status, 0, r.stderr);
  const names = list(r.stdout.trim());
  assert.ok(names.includes('addons/season_kit/season_client.gd'));
  assert.ok(names.includes('addons/season_kit/season_panel.tscn'));
  assert.ok(!names.some((n) => n.includes('heroiclabs')));
  assert.ok(names.includes('addons/season_kit/LICENSE') && names.includes('addons/season_kit/NOTICE'));
  assert.ok(names.every((n) => n.startsWith('addons/')));
});
