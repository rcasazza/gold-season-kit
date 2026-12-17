const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const c = require('../check_release.js');

const REPO = path.join(__dirname, '..', '..');
const SCRIPT = path.join(__dirname, '..', 'check_release.js');
const LICENSE = fs.readFileSync(path.join(REPO, 'LICENSE'), 'utf8');
// CI sets GITHUB_REF_TYPE/NAME on tag builds; fixture repos must not see the real tag.
const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GITHUB_REF')));

const README = `# kit

See [the addon](godot/addons/season_kit/README.md) and [limits](#known-limits).

![demo](docs/demo.gif)

## Known limits

- Missed resets: run \`season_settle\`.
- The kit targets a single Nakama node.
- The weekly season resets at 00:00 UTC on Monday.
- Leaderboard ids can't be changed.

## Pinned versions

| Nakama | 3.43.0 |
| Postgres | 16.8-alpine |
| Node | 26-alpine |
| nakama-common | v1.50.0 |
| Nakama Godot client | v3.4.0 |
| GUT | v9.7.1 |
`;

const ADDON_README = '# addon\n\n[repo](https://github.com/rcasazza/gold-season-kit)\n';

const ENV_EXAMPLE = '# keys\nNAKAMA_SESSION_KEY=defaultencryptionkey\nNAKAMA_API_PORT=7350\n';
const CONFIG_DOC = '# Configuration\n\n## .env\n\n| Variable | Default | Meaning |\n| --- | --- | --- |\n| `NAKAMA_SESSION_KEY` | x | Signs sessions. |\n| `NAKAMA_API_PORT` | 7350 | Port. |\n\n## Other\n\n| `HIDDEN` | x | Not in the .env section. |\n';
const COMPOSE_ENV = 'services:\n  nakama:\n    environment:\n      SESSION_KEY: ${NAKAMA_SESSION_KEY:-defaultencryptionkey}\n    ports:\n      - "127.0.0.1:${NAKAMA_API_PORT:-7350}:7350"\n';

function goodFiles() {
  return {
    'server/package.json': '{ "version": "0.1.0", "dependencies": { "nakama-runtime": "github:heroiclabs/nakama-common#v1.50.0" } }',
    'server/src/version.ts': "export const KIT_VERSION = '0.1.0';",
    'godot/addons/season_kit/plugin.cfg': '[plugin]\nversion="0.1.0"\n',
    'demo/gold_rush_lite/addons/season_kit/plugin.cfg': '[plugin]\nversion="0.1.0"\n',
    'CHANGELOG.md': '# Changelog\n\n## 0.1.0 - 2026-12-16\n\n- First release.\n\n## 0.0.1\n',
    'docker-compose.yml': 'services:\n  db:\n    image: postgres:16.8-alpine\n  build:\n    image: node:26-alpine\n  nakama:\n    image: heroiclabs/nakama:3.43.0\n',
    'tools/fetch_godot_deps.sh': 'fetch https://github.com/heroiclabs/nakama-godot.git v3.4.0 abc\nfetch https://github.com/bitwes/Gut.git v9.7.1 def\n',
    'README.md': README,
    'LICENSE': LICENSE,
    'godot/addons/season_kit/LICENSE': LICENSE,
    'demo/gold_rush_lite/addons/season_kit/LICENSE': LICENSE,
    'NOTICE': 'gold-season-kit\n',
    'godot/addons/season_kit/NOTICE': 'gold-season-kit\n',
    'demo/gold_rush_lite/addons/season_kit/NOTICE': 'gold-season-kit\n',
    '.gitattributes': '* text=auto eol=lf\n',
    'server/local.yml': 'session:\n  token_expiry_sec: 7200\n  refresh_token_expiry_sec: 604800\n',
    '.env.example': ENV_EXAMPLE,
    'docs/configuration.md': CONFIG_DOC,
  };
}

function png(w, h) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

function fakeRepo(overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-release-'));
  const files = { ...goodFiles(), 'docs/demo.gif': 'GIF', 'docs/icon.png': png(256, 256), 'docs/thumbnail.png': png(1280, 720), 'godot/addons/season_kit/README.md': ADDON_README, 'demo/gold_rush_lite/addons/season_kit/README.md': ADDON_README, ...overrides };
  for (const [f, text] of Object.entries(files)) {
    if (text === null) continue;
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
  return root;
}

const errorsOf = (root) => c.run(root, {}).flatMap(([, e]) => e);

// --- whole runs ---

test('a consistent repo passes every check', () => {
  assert.deepEqual(errorsOf(fakeRepo()), []);
});

test('the real repository passes', () => {
  const lines = [];
  assert.equal(c.main([REPO], (l) => lines.push(l)), 0, lines.join('\n'));
  assert.match(lines.at(-1), /release check passed/);
});

test('CLI exits 0 on a good repo and 1 with every problem listed on a bad one', () => {
  const good = spawnSync(process.execPath, [SCRIPT, fakeRepo()], { encoding: 'utf8', env: CLEAN_ENV });
  assert.equal(good.status, 0, good.stdout);
  const bad = spawnSync(process.execPath, [SCRIPT, fakeRepo({ LICENSE: 'MIT License', 'README.md': 'Work in progress', '.gitattributes': null })], { encoding: 'utf8', env: CLEAN_ENV });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /FAIL license/);
  assert.match(bad.stdout, /FAIL wip/);
  assert.match(bad.stdout, /FAIL limits/);
  assert.match(bad.stdout, /FAIL line endings/);
  assert.match(bad.stdout, /\d+ problem\(s\)/);
});

test('works on a folder that is not a git checkout and skips ignored folders', () => {
  const root = fakeRepo({ 'node_modules/x/README.md': '[broken](nowhere.md)', '.godot/a.md': '[x](y.md)' });
  assert.ok(!fs.existsSync(path.join(root, '.git')));
  assert.deepEqual(errorsOf(root), []);
  assert.ok(!c.listFiles(root).some((f) => f.startsWith('node_modules/')));
});

test('ignores Markdown inside the fetched third-party addons', () => {
  const root = fakeRepo({ 'demo/gold_rush_lite/addons/gut/README.md': '[x](missing.md)', 'godot/addons/com.heroiclabs.nakama/README.md': '[x](missing.md)' });
  assert.deepEqual(errorsOf(root), []);
});

// --- versions ---

for (const file of ['server/package.json', 'server/src/version.ts', 'godot/addons/season_kit/plugin.cfg', 'demo/gold_rush_lite/addons/season_kit/plugin.cfg', 'CHANGELOG.md']) {
  test(`versions: a different version in ${file} fails`, () => {
    const files = goodFiles();
    files[file] = files[file].replace('0.1.0', '0.2.0');
    const errors = c.checkVersions(files);
    assert.equal(errors.length, 1);
    assert.match(errors[0], new RegExp(`versions differ.*${file.replace(/[.]/g, '\\.')}=0\\.2\\.0`));
  });
}

test('versions: a missing file or unreadable version is reported, not thrown', () => {
  const files = goodFiles();
  delete files['CHANGELOG.md'];
  files['server/src/version.ts'] = 'nothing here';
  const errors = c.checkVersions(files);
  assert.ok(errors.some((e) => /CHANGELOG\.md/.test(e)));
  assert.ok(errors.some((e) => /version\.ts/.test(e)));
});

test('versions: the newest CHANGELOG entry counts, also written as [v0.1.0]', () => {
  const files = goodFiles();
  files['CHANGELOG.md'] = '## [v0.1.0] - 2026-12-16\n\n## [0.0.9]\n';
  assert.deepEqual(c.checkVersions(files), []);
});

// --- pins ---

const pinCases = [
  ['Nakama image', 'docker-compose.yml', 'nakama:3.43.0', 'nakama:3.44.0'],
  ['Postgres image', 'docker-compose.yml', 'postgres:16.8-alpine', 'postgres:17.0-alpine'],
  ['Node build image', 'docker-compose.yml', 'node:26-alpine', 'node:24-alpine'],
  ['nakama-common', 'server/package.json', '#v1.50.0', '#v1.51.0'],
  ['Nakama Godot client', 'tools/fetch_godot_deps.sh', '.git v3.4.0', '.git v3.5.0'],
  ['GUT', 'tools/fetch_godot_deps.sh', '.git v9.7.1', '.git v9.8.0'],
];
for (const [what, file, from, to] of pinCases) {
  test(`pins: README not matching the ${what} pin fails`, () => {
    const files = goodFiles();
    files[file] = files[file].replace(from, to);
    const errors = c.checkPins(files);
    assert.equal(errors.length, 1, errors.join('\n'));
    assert.match(errors[0], new RegExp(what));
  });
}

test('pins: a pin missing from its source file is reported', () => {
  const files = goodFiles();
  files['docker-compose.yml'] = 'services: {}';
  assert.equal(c.checkPins(files).length, 3);
});

test('pins: no "Pinned versions" section fails', () => {
  const files = goodFiles();
  files['README.md'] = README.replace('## Pinned versions', '## Versions');
  assert.deepEqual(c.checkPins(files), ['README.md has no "Pinned versions" section']);
});

test('pins: a longer version that only contains the pin does not count', () => {
  const files = goodFiles();
  files['README.md'] = README.replace('| Nakama | 3.43.0 |', '| Nakama | 3.43.01 |');
  assert.match(c.checkPins(files).join(), /Nakama image 3\.43\.0/);
  files['README.md'] = README.replace('| Nakama | 3.43.0 |', '| Nakama | `heroiclabs/nakama:3.43.0` |');
  assert.deepEqual(c.checkPins(files), [], 'backticks and an image prefix are fine');
});

test('pins: a version mentioned elsewhere in the README does not count', () => {
  const files = goodFiles();
  files['README.md'] = README.replace('| GUT | v9.7.1 |', '') + '\n## Tests\n\nGUT v9.7.1\n';
  assert.match(c.checkPins(files).join(), /GUT v9\.7\.1/);
});

// --- links ---

const exists = (set) => (p) => set.includes(p);

test('links: relative file links, images and same-file anchors that resolve pass', () => {
  const md = { 'README.md': '# Top\n\n## Known limits\n\n[a](docs/a.md) ![g](docs/demo.gif) [b](#known-limits) [c](docs/a.md#part-two)', 'docs/a.md': '# A\n\n## Part two\n\n[up](../README.md#top)' };
  assert.deepEqual(c.checkLinks(md, exists(['docs/a.md', 'docs/demo.gif', 'README.md'])), []);
});

test('links: a missing file, a missing anchor and a link outside the repo fail', () => {
  const md = { 'README.md': '# Top\n\n[a](docs/missing.md) [b](#nope) [c](../outside.md)', 'docs/a.md': '# A\n\n[x](../README.md#absent)' };
  const errors = c.checkLinks(md, exists(['README.md', 'docs/a.md']));
  assert.equal(errors.length, 4, errors.join('\n'));
  assert.ok(errors.some((e) => /missing\.md/.test(e)));
  assert.ok(errors.some((e) => /#nope/.test(e)));
  assert.ok(errors.some((e) => /outside\.md/.test(e)));
  assert.ok(errors.some((e) => /docs\/a\.md: no heading for \.\.\/README\.md#absent/.test(e)));
});

test('links: http, https and mailto links, code spans and code blocks are ignored', () => {
  const md = { 'README.md': '[x](https://example.com/a) [m](mailto:a@b.c) `[y](nope.md)`\n\n```\n[z](nope.md)\n```\n' };
  assert.deepEqual(c.checkLinks(md, exists([])), []);
});

test('links: anchors follow GitHub rules (case, punctuation, code)', () => {
  assert.equal(c.slug('Quick start (about 15 minutes)'), 'quick-start-about-15-minutes');
  assert.equal(c.slug('Demo: Gold Rush Lite'), 'demo-gold-rush-lite');
  assert.equal(c.slug('`SeasonKitClient`'), 'seasonkitclient');
  assert.equal(c.slug('`season_settle` and *emphasis*'), 'season_settle-and-emphasis');
  assert.ok(!c.anchors('```\n# not a heading\n```\n').has('not-a-heading'));
});

test('links: a malformed percent-encoding is reported, not thrown', () => {
  assert.deepEqual(c.checkLinks({ 'README.md': '[a](docs/%E0%A4%A.md)' }, exists([])), ['README.md: malformed link docs/%E0%A4%A.md']);
});

test('links: a link with a title and an encoded space resolves', () => {
  const md = { 'README.md': '[a](docs/my%20file.md "title")' };
  assert.deepEqual(c.checkLinks(md, exists(['docs/my file.md'])), []);
});

// --- limits, license, wip ---

for (const [term, cut] of [['season_settle', '`season_settle`'], ['single node', 'single Nakama node'], ['UTC weekly reset', 'UTC'], ['leaderboard ids', 'Leaderboard ids']]) {
  test(`limits: missing ${term} fails`, () => {
    assert.deepEqual(c.checkLimits(README.replace(cut, 'something')), [`README "Known limits" doesn't cover ${term}`]);
  });
}

test('limits: terms outside the Known limits section do not count', () => {
  const readme = '# kit\n\nseason_settle single node UTC leaderboard ids\n\n## Known limits\n\nNone.\n';
  assert.equal(c.checkLimits(readme).length, 4);
  assert.deepEqual(c.checkLimits('# kit'), ['README.md has no "Known limits" section']);
  assert.equal(c.checkLimits(undefined).length, 1);
});

test('limits: a # line inside a code block is not a heading', () => {
  const readme = '## Known limits\n\n```bash\n# comment\n```\n\nseason_settle, single node, UTC, leaderboard id\n\n## Next\n';
  assert.deepEqual(c.checkLimits(readme), []);
  assert.equal(c.section('```\n## Known limits\n```\n', 'Known limits'), null);
});

test('limits: the section ends at the next heading of the same level, not at a subheading', () => {
  const readme = '## Known limits\n\n### Seasons\n\nseason_settle, single node, UTC, leaderboard id\n\n## Next\n';
  assert.deepEqual(c.checkLimits(readme), []);
  assert.equal(c.section('## A\n\nx\n\n## B\n\ny', 'A').trim(), 'x');
});

test('license: Apache 2.0 with a copyright line and an identical addon copy passes', () => {
  assert.deepEqual(c.checkLicense(LICENSE, LICENSE), []);
  const range = LICENSE.replace(/^Copyright 2026/, 'Copyright 2026-2027');
  assert.deepEqual(c.checkLicense(range, range), []);
});

test('license: MIT, a truncated copy, no copyright line and a missing file fail', () => {
  assert.deepEqual(c.checkLicense('MIT License\n', 'MIT License\n'), [
    'LICENSE must start with "Copyright <year> <holder>" and a blank line', 'LICENSE is not the Apache License 2.0 text']);
  const truncated = LICENSE.slice(0, 2000);
  assert.deepEqual(c.checkLicense(truncated, truncated), ['LICENSE is not the Apache License 2.0 text']);
  const bare = LICENSE.replace(/^Copyright[^\n]*\n\n/, '');
  assert.deepEqual(c.checkLicense(bare, bare), ['LICENSE must start with "Copyright <year> <holder>" and a blank line']);
  const noYear = LICENSE.replace(/^Copyright 2026/, 'Copyright');
  assert.equal(c.checkLicense(noYear, noYear).length, 1);
  assert.equal(c.checkLicense(undefined, undefined).length, 3);
});

test('notice: must exist and the addon copy must match', () => {
  assert.deepEqual(c.checkNotice('n', 'n'), []);
  assert.deepEqual(c.checkNotice(undefined, 'n'), ['NOTICE is missing']);
  assert.deepEqual(c.checkNotice('n', undefined), ['godot/addons/season_kit/NOTICE is missing (copy NOTICE into the addon folder)']);
  assert.deepEqual(c.checkNotice('n', 'm'), ['godot/addons/season_kit/NOTICE differs from NOTICE']);
  const errors = errorsOf(fakeRepo({ 'godot/addons/season_kit/NOTICE': 'changed', 'demo/gold_rush_lite/addons/season_kit/NOTICE': 'changed' }));
  assert.deepEqual(errors, ['godot/addons/season_kit/NOTICE differs from NOTICE']);
});

test('license: the addon copy must exist and match', () => {
  assert.deepEqual(c.checkLicense(LICENSE, undefined), ['godot/addons/season_kit/LICENSE is missing (copy LICENSE into the addon folder)']);
  assert.deepEqual(c.checkLicense(LICENSE, LICENSE + 'x'), ['godot/addons/season_kit/LICENSE differs from LICENSE']);
});

test('icon: a square PNG of 128px or more passes; others fail', () => {
  assert.deepEqual(c.checkIcon(png(256, 256)), []);
  assert.deepEqual(c.checkIcon(png(128, 128)), []);
  assert.deepEqual(c.checkIcon(png(256, 128)), ['docs/icon.png must be square (is 256x128)']);
  assert.deepEqual(c.checkIcon(png(64, 64)), ['docs/icon.png must be at least 128x128 (is 64x64)']);
  assert.deepEqual(c.checkIcon(Buffer.from('GIF89a not a png at all......')), ['docs/icon.png is not a PNG']);
  assert.deepEqual(c.checkIcon(Buffer.alloc(4)), ['docs/icon.png is not a PNG']);
  assert.deepEqual(c.checkIcon(undefined), ['docs/icon.png is missing']);
  assert.deepEqual(errorsOf(fakeRepo({ 'docs/icon.png': null })), ['docs/icon.png is missing']);
  const ignored = fakeRepo({ '.gitignore': 'docs/icon.png\n' });
  spawnSync('git', ['init', '-q'], { cwd: ignored });
  assert.deepEqual(errorsOf(ignored), ['docs/icon.png is missing'], 'an ignored icon would 404 on GitHub');
});

test('wip: unfinished wording in either README fails; clean READMEs pass', () => {
  assert.deepEqual(c.checkWip({ 'README.md': README, 'a/README.md': '# addon' }), []);
  for (const phrase of ['> Work in progress', 'Done in milestone 5.', 'The demo comes next.', 'TODO: docs', 'Godot 4.8 is not yet verified.']) {
    const errors = c.checkWip({ 'README.md': README, 'a/README.md': phrase });
    assert.equal(errors.length, 1, phrase);
    assert.match(errors[0], /^a\/README\.md still says/);
  }
  assert.deepEqual(c.checkWip({ 'README.md': undefined }), []);
  assert.deepEqual(c.checkWip({ 'README.md': 'a todo list' }), [], 'only upper-case TODO counts');
});

test('line endings: eol=lf for *.sh or * passes; missing or other patterns fail', () => {
  assert.deepEqual(c.checkAttributes('* text=auto eol=lf\n'), []);
  assert.deepEqual(c.checkAttributes('*.gd text eol=lf\n*.sh text eol=lf\n'), []);
  assert.equal(c.checkAttributes('*.gd text eol=lf\n').length, 1);
  assert.equal(c.checkAttributes('*.sh text eol=crlf\n').length, 1);
  assert.equal(c.checkAttributes(undefined).length, 1);
  assert.equal(c.checkAttributes('* text=auto eol=lf\n*.sh text eol=crlf\n').length, 1, 'a later *.sh rule overrides *');
  assert.deepEqual(c.checkAttributes('*.sh eol=crlf\n*.sh eol=lf\n'), []);
});

test('tag: checked only on tag builds, and must be v<version>', () => {
  assert.deepEqual(c.checkTag({}, '0.1.0'), []);
  assert.deepEqual(c.checkTag({ GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'main' }, '0.1.0'), []);
  assert.deepEqual(c.checkTag({ GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v0.1.0' }, '0.1.0'), []);
  assert.deepEqual(c.checkTag({ GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v0.2.0' }, '0.1.0'), ["tag v0.2.0 doesn't match version v0.1.0"]);
  assert.equal(c.checkTag({ GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: '0.1.0' }, '0.1.0').length, 1);
});

test('a full run on a tag build with the wrong tag fails', () => {
  const errors = c.run(fakeRepo(), { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v9.9.9' }).flatMap(([, e]) => e);
  assert.deepEqual(errors, ["tag v9.9.9 doesn't match version v0.1.0"]);
});

// --- addon copy ---

test('addon copy: identical trees pass; a changed, missing or extra file fails', () => {
  const b = (s) => Buffer.from(s);
  const src = { 'a.gd': b('x'), 'a.gd.uid': b('uid://1'), 'sub/c.tscn': b('c') };
  assert.deepEqual(c.checkAddonCopy(src, { ...src }), []);
  const errors = c.checkAddonCopy(src, { 'a.gd': b('y'), 'sub/c.tscn': b('c'), 'extra.gd': b('e') });
  assert.equal(errors.length, 3);
  assert.ok(errors.some((e) => /a\.gd differs/.test(e)));
  assert.ok(errors.some((e) => /a\.gd\.uid is missing/.test(e)));
  assert.ok(errors.some((e) => /extra\.gd is not in/.test(e)));
});

test('addon copy: .DS_Store files are ignored on both sides', () => {
  const root = fakeRepo({ 'demo/gold_rush_lite/addons/season_kit/.DS_Store': 'x', 'godot/addons/season_kit/sub/.DS_Store': 'y' });
  assert.deepEqual(errorsOf(root), []);
});

test('links: a link to a file that exists only locally (ignored) fails in a git checkout', () => {
  const root = fakeRepo({ '.gitignore': 'dist/\n', 'dist/kit.zip': 'zip', 'README.md': README + '\n[zip](dist/kit.zip) [tools](godot/addons/)\n' });
  spawnSync('git', ['init', '-q'], { cwd: root });
  const errors = errorsOf(root);
  assert.deepEqual(errors, ['README.md: broken link dist/kit.zip']);
});

test('addon copy: a missing copy folder is reported in a full run', () => {
  const root = fakeRepo({ 'godot/addons/season_kit/season_client.gd': 'extends RefCounted' });
  const errors = errorsOf(root);
  assert.ok(errors.some((e) => /season_client\.gd is missing/.test(e)), errors.join('\n'));
  assert.deepEqual(c.readTree(path.join(root, 'nope')), {});
});

test('thumbnail: a 16:9 PNG of 640px or more passes; others fail', () => {
  assert.deepEqual(c.checkThumbnail(png(1280, 720)), []);
  assert.deepEqual(c.checkThumbnail(png(640, 360)), []);
  assert.deepEqual(c.checkThumbnail(png(1920, 1080)), []);
  assert.deepEqual(c.checkThumbnail(png(1280, 721)), ['docs/thumbnail.png must be 16:9 (is 1280x721)']);
  assert.deepEqual(c.checkThumbnail(png(256, 256)), ['docs/thumbnail.png must be 16:9 (is 256x256)']);
  assert.deepEqual(c.checkThumbnail(png(320, 180)), ['docs/thumbnail.png must be at least 640x360 (is 320x180)']);
  assert.deepEqual(c.checkThumbnail(Buffer.from('GIF89a not a png at all......')), ['docs/thumbnail.png is not a PNG']);
  assert.deepEqual(c.checkThumbnail(Buffer.alloc(4)), ['docs/thumbnail.png is not a PNG']);
  assert.deepEqual(c.checkThumbnail(undefined), ['docs/thumbnail.png is missing']);
  assert.deepEqual(errorsOf(fakeRepo({ 'docs/thumbnail.png': null })), ['docs/thumbnail.png is missing']);
  assert.deepEqual(errorsOf(fakeRepo({ 'docs/thumbnail.png': png(1280, 1280) })), ['docs/thumbnail.png must be 16:9 (is 1280x1280)']);
  const ignored = fakeRepo({ '.gitignore': 'docs/thumbnail.png\n' });
  spawnSync('git', ['init', '-q'], { cwd: ignored });
  assert.deepEqual(errorsOf(ignored), ['docs/thumbnail.png is missing'], 'an ignored thumbnail is not in the repository');
});

// --- sessions ---

test('sessions: the real local.yml passes and a refresh lifetime longer than the session passes', () => {
  assert.deepEqual(c.checkSessions(fs.readFileSync(path.join(REPO, 'server/local.yml'), 'utf8')), []);
  assert.deepEqual(c.checkSessions('logger:\n  level: INFO\nsession:  # lifetimes\n  # a comment\n  token_expiry_sec: 60\n  refresh_token_expiry_sec: 61 # just longer\nruntime:\n  x: 1\n'), []);
});

test('sessions: a refresh token that expires first, or at the same time, fails', () => {
  assert.match(c.checkSessions('session:\n  token_expiry_sec: 7200\n  refresh_token_expiry_sec: 3600\n')[0], /refresh_token_expiry_sec \(3600\) must be longer than session.token_expiry_sec \(7200\)/);
  assert.equal(c.checkSessions('session:\n  token_expiry_sec: 7200\n  refresh_token_expiry_sec: 7200\n').length, 1);
});

test("sessions: missing values fail, since Nakama's defaults would apply", () => {
  assert.deepEqual(c.checkSessions('session:\n  token_expiry_sec: 7200\n'), ["server/local.yml doesn't set session.refresh_token_expiry_sec"]);
  assert.deepEqual(c.checkSessions('session:\n  refresh_token_expiry_sec: 7200\n'), ["server/local.yml doesn't set session.token_expiry_sec"]);
  assert.deepEqual(c.checkSessions('logger:\n  level: INFO\n'), ['server/local.yml has no session section']);
  assert.deepEqual(c.checkSessions(undefined), ['server/local.yml is missing']);
});

test('sessions: keys outside the session section do not count', () => {
  const yml = 'session:\n  token_expiry_sec: 7200\nconsole:\n  refresh_token_expiry_sec: 604800\n';
  assert.deepEqual(c.checkSessions(yml), ["server/local.yml doesn't set session.refresh_token_expiry_sec"]);
});

test('sessions: values that are not positive whole numbers fail', () => {
  for (const bad of ['0', '-5', '1.5', '1e6', '"7200"', '7200s']) {
    const errs = c.checkSessions(`session:\n  token_expiry_sec: ${bad}\n  refresh_token_expiry_sec: 604800\n`);
    assert.equal(errs.length, 1, bad);
    assert.match(errs[0], /positive whole number/, bad);
  }
});

test('sessions: a repo with a bad local.yml fails the whole run', () => {
  const errs = errorsOf(fakeRepo({ 'server/local.yml': 'session:\n  token_expiry_sec: 7200\n' }));
  assert.deepEqual(errs, ["server/local.yml doesn't set session.refresh_token_expiry_sec"]);
  assert.deepEqual(errorsOf(fakeRepo({ 'server/local.yml': null })), ['server/local.yml is missing']);
});

test('sessions: comments at column 0, blank lines and CRLF inside the section are fine', () => {
  assert.deepEqual(c.checkSessions('session:\n# old: token_expiry_sec: 60\n\n  token_expiry_sec: 7200\n  refresh_token_expiry_sec: 604800\n'), []);
  assert.deepEqual(c.checkSessions('session:\r\n  token_expiry_sec: 7200\r\n  refresh_token_expiry_sec: 604800\r\n'), []);
});

test('sessions: a session key nested under another section does not count', () => {
  const yml = 'console:\n  session:\n    token_expiry_sec: 7200\n    refresh_token_expiry_sec: 604800\n';
  assert.deepEqual(c.checkSessions(yml), ['server/local.yml has no session section']);
});

// --- env ---

test('env: the real repo passes, and every compose variable listed and documented passes', () => {
  const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
  assert.deepEqual(c.checkEnv(read('docker-compose.yml'), read('.env.example'), read('docs/configuration.md')), []);
  assert.deepEqual(c.checkEnv(COMPOSE_ENV, ENV_EXAMPLE, CONFIG_DOC), []);
});

test('env: the real compose file passes the signing keys to Nakama', () => {
  const compose = fs.readFileSync(path.join(REPO, 'docker-compose.yml'), 'utf8');
  for (const [v, flag] of [['NAKAMA_SESSION_KEY', 'session.encryption_key'], ['NAKAMA_REFRESH_KEY', 'session.refresh_encryption_key'], ['NAKAMA_CONSOLE_SIGNING_KEY', 'console.signing_key']]) {
    assert.match(compose, new RegExp('\\$\\{' + v + '-'), v); // no colon, so an empty key isn't replaced by the default
    assert.match(compose, new RegExp('--' + flag.replace('.', '\\.') + ' '), flag);
  }
});

test('env: a compose variable missing from .env.example or the docs fails', () => {
  const compose = COMPOSE_ENV + '      X: ${NAKAMA_REFRESH_KEY:-r}\n';
  assert.deepEqual(c.checkEnv(compose, ENV_EXAMPLE, CONFIG_DOC), [
    "docker-compose.yml reads NAKAMA_REFRESH_KEY, but .env.example doesn't set it",
    "docker-compose.yml reads NAKAMA_REFRESH_KEY, but docs/configuration.md doesn't list it under .env",
  ]);
});

test('env: a .env.example setting missing from the docs fails; one documented outside the .env section does not count', () => {
  assert.deepEqual(c.checkEnv(COMPOSE_ENV, ENV_EXAMPLE + 'HIDDEN=1\n', CONFIG_DOC), [".env.example sets HIDDEN, but docs/configuration.md doesn't list it under .env"]);
});

test('env: commented-out settings and $$ shell variables are ignored', () => {
  const compose = COMPOSE_ENV + '    command: echo "$$SESSION_KEY"\n';
  assert.deepEqual(c.checkEnv(compose, ENV_EXAMPLE + '# OLD_KEY=1\n', CONFIG_DOC), []);
});

test('env: missing files are reported, not thrown', () => {
  assert.deepEqual(c.checkEnv(undefined, ENV_EXAMPLE, CONFIG_DOC), ['docker-compose.yml, .env.example or docs/configuration.md is missing']);
  assert.deepEqual(errorsOf(fakeRepo({ '.env.example': null })), ['docker-compose.yml, .env.example or docs/configuration.md is missing']);
});

test('env: a configuration.md without a .env section is reported, not thrown', () => {
  assert.deepEqual(c.checkEnv(COMPOSE_ENV, ENV_EXAMPLE, '# Configuration\n\n## Other\n'), ['docs/configuration.md has no ".env" section']);
});

test('env: an escaped $${X} for the container shell is not a compose variable', () => {
  assert.deepEqual(c.checkEnv(COMPOSE_ENV + '    command: echo "$${HOME}"\n', ENV_EXAMPLE, CONFIG_DOC), []);
});
