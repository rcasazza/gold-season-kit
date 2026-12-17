#!/usr/bin/env node
// Release consistency check. Run before tagging; CI runs it on every push.
//
//   node tools/check_release.js [repo_root]
//
// Checks that versions agree, the README's pinned versions match the files that pin them,
// relative links in Markdown files resolve, the README lists the known limits, LICENSE is
// Apache 2.0, and the demo's copy of the addon matches godot/addons/season_kit.
// Prints every failure and exits 1 if there are any. No dependencies.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ADDON = 'godot/addons/season_kit';
const ADDON_COPY = 'demo/gold_rush_lite/addons/season_kit';
const LIMIT_TERMS = [
  ['season_settle', /season_settle/],
  ['single node', /single (Nakama )?node/i],
  ['UTC weekly reset', /UTC/],
  ['leaderboard ids', /leaderboard ids?\b/i],
];

// Text of the `## title` section (up to the next heading of the same or higher level).
function section(markdown, title) {
  const lines = markdown.split('\n');
  // Heading level of each line, or 0; lines inside fenced code blocks are never headings.
  let inFence = false;
  const levels = lines.map((l) => {
    if (/^\s*```/.test(l)) { inFence = !inFence; return 0; }
    const m = !inFence && l.match(/^(#{1,6}) /);
    return m ? m[1].length : 0;
  });
  const start = lines.findIndex((l, i) => levels[i] && l.replace(/^#+ /, '').trim().toLowerCase() === title.toLowerCase());
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (levels[i] && levels[i] <= levels[start]) { end = i; break; }
  }
  return lines.slice(start + 1, end).join('\n');
}

function match1(text, re, what) {
  const m = re.exec(text || '');
  if (!m) throw new Error(`can't find ${what}`);
  return m[1];
}

function checkVersions(files) {
  const found = {};
  const errors = [];
  const read = (name, re) => {
    try { found[name] = match1(files[name], re, `the version in ${name}`); } catch (e) { errors.push(e.message); }
  };
  read('server/package.json', /"version"\s*:\s*"([^"]+)"/);
  read('server/src/version.ts', /KIT_VERSION\s*=\s*'([^']+)'/);
  read(`${ADDON}/plugin.cfg`, /^version="([^"]+)"/m);
  read(`${ADDON_COPY}/plugin.cfg`, /^version="([^"]+)"/m);
  read('CHANGELOG.md', /^## \[?v?(\d+\.\d+\.\d+[^\] ]*)/m);
  const values = new Set(Object.values(found));
  if (values.size > 1) {
    errors.push('versions differ: ' + Object.entries(found).map(([k, v]) => `${k}=${v}`).join(', '));
  }
  return errors;
}

// Each pin comes from the file that actually pins it; the README's "Pinned versions" section
// must mention it.
function checkPins(files) {
  const errors = [];
  const pins = [];
  const want = (what, file, re) => {
    try { pins.push([what, match1(files[file], re, `${what} in ${file}`)]); } catch (e) { errors.push(e.message); }
  };
  want('Nakama image', 'docker-compose.yml', /image:\s*heroiclabs\/nakama:(\S+)/);
  want('Postgres image', 'docker-compose.yml', /image:\s*postgres:(\S+)/);
  want('Node build image', 'docker-compose.yml', /image:\s*node:(\S+)/);
  want('nakama-common', 'server/package.json', /nakama-common#([^"]+)"/);
  want('Nakama Godot client', 'tools/fetch_godot_deps.sh', /nakama-godot\.git (\S+)/);
  want('GUT', 'tools/fetch_godot_deps.sh', /Gut\.git (\S+)/);
  const pinned = section(files['README.md'] || '', 'Pinned versions');
  if (pinned === null) return errors.concat('README.md has no "Pinned versions" section');
  for (const [what, value] of pins) {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`(^|[^\\w.-])${escaped}($|[^\\w.-])`).test(pinned)) errors.push(`README "Pinned versions" doesn't mention ${what} ${value}`);
  }
  return errors;
}

// GitHub-style heading anchor.
function slug(heading) {
  return heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
}

function anchors(markdown) {
  const set = new Set();
  let inFence = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const m = !inFence && line.match(/^#{1,6} (.+)$/);
    if (m) set.add(slug(m[1]));
  }
  return set;
}

// links: { file: markdown text }, exists(relativePath) -> bool
function checkLinks(markdownFiles, exists) {
  const errors = [];
  for (const [file, text] of Object.entries(markdownFiles)) {
    const body = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
    const re = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    let m;
    while ((m = re.exec(body))) {
      const target = m[1];
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // http:, https:, mailto:
      const [p, hash] = target.split('#');
      if (p === '') {
        if (hash && !anchors(text).has(hash)) errors.push(`${file}: no heading for #${hash}`);
        continue;
      }
      let decoded;
      try { decoded = decodeURI(p); } catch { errors.push(`${file}: malformed link ${target}`); continue; }
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), decoded));
      if (resolved.startsWith('..') || !exists(resolved)) {
        errors.push(`${file}: broken link ${target}`);
      } else if (hash && resolved.endsWith('.md') && markdownFiles[resolved] !== undefined && !anchors(markdownFiles[resolved]).has(hash)) {
        errors.push(`${file}: no heading for ${target}`);
      }
    }
  }
  return errors;
}

function checkLimits(readme) {
  const limits = section(readme || '', 'Known limits');
  if (limits === null) return ['README.md has no "Known limits" section'];
  return LIMIT_TERMS.filter(([, re]) => !re.test(limits)).map(([name]) => `README "Known limits" doesn't cover ${name}`);
}

// The Godot Asset Library needs a copyright line (year and holder) with the license text,
// and the addon folder carries its own identical copy.
function checkLicense(text, addonCopy) {
  const t = text || '';
  const m = /^Copyright (\d{4})(?:[-–]\d{4})? (\S.*)\n\s*\n([\s\S]*)$/.exec(t);
  const errors = [];
  if (!m) errors.push('LICENSE must start with "Copyright <year> <holder>" and a blank line');
  // Judge the license text on its own, after any leading copyright paragraph, so one problem
  // is reported once.
  const body = m ? m[3] : t.replace(/^Copyright[^\n]*\n\s*\n/, '');
  if (!/^\s*Apache License\s*\n\s*Version 2\.0, January 2004/.test(body) || !body.includes('END OF TERMS AND CONDITIONS')) {
    errors.push('LICENSE is not the Apache License 2.0 text');
  }
  if (addonCopy === undefined) errors.push(`${ADDON}/LICENSE is missing (copy LICENSE into the addon folder)`);
  else if (addonCopy !== t) errors.push(`${ADDON}/LICENSE differs from LICENSE`);
  return errors;
}

// Apache-2.0 section 4(d): the NOTICE file travels with the addon.
function checkNotice(text, addonCopy) {
  if (!text) return ['NOTICE is missing'];
  if (addonCopy === undefined) return [`${ADDON}/NOTICE is missing (copy NOTICE into the addon folder)`];
  return addonCopy === text ? [] : [`${ADDON}/NOTICE differs from NOTICE`];
}

// Godot Asset Library icon: PNG, square, at least 128x128 (read from the PNG header).
function checkIcon(buf) {
  if (!buf) return ['docs/icon.png is missing'];
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig) || buf.toString('ascii', 12, 16) !== 'IHDR') return ['docs/icon.png is not a PNG'];
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  if (w !== h) return [`docs/icon.png must be square (is ${w}x${h})`];
  if (w < 128) return [`docs/icon.png must be at least 128x128 (is ${w}x${h})`];
  return [];
}

// Godot Asset Store thumbnail: PNG, exactly 16:9, at least 640 wide.
function checkThumbnail(buf) {
  if (!buf) return ['docs/thumbnail.png is missing'];
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig) || buf.toString('ascii', 12, 16) !== 'IHDR') return ['docs/thumbnail.png is not a PNG'];
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  if (w * 9 !== h * 16) return [`docs/thumbnail.png must be 16:9 (is ${w}x${h})`];
  if (w < 640) return [`docs/thumbnail.png must be at least 640x360 (is ${w}x${h})`];
  return [];
}

const WIP_PHRASES = [/work in progress/i, /\bmilestone \d/i, /comes next/i, /\bTODO\b/, /not yet verified/i];

// readmes: { file: text }
function checkWip(readmes) {
  const errors = [];
  for (const [file, text] of Object.entries(readmes)) {
    for (const re of WIP_PHRASES) {
      const m = re.exec(text || '');
      if (m) errors.push(`${file} still says "${m[0]}"`);
    }
  }
  return errors;
}

// Line endings: shell scripts must stay LF or they break in Git Bash on Windows.
// Later lines override earlier ones, as in git, so the last rule for * or *.sh decides.
function checkAttributes(text) {
  let eol = null;
  for (const line of (text || '').split('\n')) {
    const m = line.trim().match(/^(\*|\*\.sh)\s+(.*)$/);
    const e = m && m[2].match(/\beol=(\w+)/);
    if (e) eol = e[1];
  }
  return eol === 'lf' ? [] : ['.gitattributes must set eol=lf for *.sh (or *)'];
}

// Nakama's session settings in server/local.yml: a refresh token that expires before the
// session token makes sessions impossible to refresh, so players are logged out at expiry.
function checkSessions(yml) {
  if (yml === undefined) return ['server/local.yml is missing'];
  const lines = yml.split(/\r?\n/);
  const start = lines.findIndex((l) => /^session:\s*(#.*)?$/.test(l));
  if (start < 0) return ['server/local.yml has no session section'];
  const values = {};
  for (const l of lines.slice(start + 1)) {
    if (/^\s*(#|$)/.test(l)) continue; // comments and blank lines, at any indent
    if (/^\S/.test(l)) break; // the next top-level key ends the section
    const m = /^\s+(token_expiry_sec|refresh_token_expiry_sec):\s*([^\s#]+)/.exec(l);
    if (m) values[m[1]] = m[2];
  }
  const errors = [];
  for (const key of ['token_expiry_sec', 'refresh_token_expiry_sec']) {
    if (values[key] === undefined) errors.push(`server/local.yml doesn't set session.${key}`);
    else if (!/^[1-9]\d*$/.test(values[key])) errors.push(`server/local.yml session.${key} must be a positive whole number of seconds, not ${values[key]}`);
  }
  if (errors.length === 0 && Number(values.refresh_token_expiry_sec) <= Number(values.token_expiry_sec)) {
    errors.push(`server/local.yml session.refresh_token_expiry_sec (${values.refresh_token_expiry_sec}) must be longer than session.token_expiry_sec (${values.token_expiry_sec})`);
  }
  return errors;
}

// Every variable docker-compose.yml reads must be in .env.example and in the .env table of
// docs/configuration.md, so no setting (least of all a key) is left at a hidden default.
function checkEnv(compose, envExample, configDoc) {
  if (compose === undefined || envExample === undefined || configDoc === undefined) {
    return ['docker-compose.yml, .env.example or docs/configuration.md is missing'];
  }
  // ${VAR}, not $${...} (an escaped $ for the container's shell).
  const used = [...new Set([...compose.matchAll(/(?<!\$)\$\{([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]))];
  const listed = new Set([...envExample.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]));
  const envSection = section(configDoc, '.env');
  if (envSection === null || envSection === undefined) return ['docs/configuration.md has no ".env" section'];
  const documented = new Set([...envSection.matchAll(/^\|\s*`([A-Z][A-Z0-9_]*)`/gm)].map((m) => m[1]));
  const errors = [];
  for (const v of used) {
    if (!listed.has(v)) errors.push(`docker-compose.yml reads ${v}, but .env.example doesn't set it`);
    if (!documented.has(v)) errors.push(`docker-compose.yml reads ${v}, but docs/configuration.md doesn't list it under .env`);
  }
  for (const v of listed) {
    if (!documented.has(v)) errors.push(`.env.example sets ${v}, but docs/configuration.md doesn't list it under .env`);
  }
  return errors;
}

// On a tag build the tag must be v<version>.
function checkTag(env, version) {
  if (env.GITHUB_REF_TYPE !== 'tag') return [];
  const want = `v${version}`;
  return env.GITHUB_REF_NAME === want ? [] : [`tag ${env.GITHUB_REF_NAME} doesn't match version ${want}`];
}

// trees: { relativePath: Buffer } for the addon and its copy.
function checkAddonCopy(source, copy) {
  const errors = [];
  for (const f of Object.keys(source)) {
    if (!(f in copy)) errors.push(`${ADDON_COPY}/${f} is missing (run tools/sync_addon.sh)`);
    else if (!source[f].equals(copy[f])) errors.push(`${ADDON_COPY}/${f} differs from ${ADDON}/${f} (run tools/sync_addon.sh)`);
  }
  for (const f of Object.keys(copy)) {
    if (!(f in source)) errors.push(`${ADDON_COPY}/${f} is not in ${ADDON} (run tools/sync_addon.sh)`);
  }
  return errors;
}

function readTree(dir) {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.DS_Store') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else out[r] = fs.readFileSync(path.join(d, e.name));
    }
  };
  walk(dir, '');
  return out;
}

// Tracked files when the root is a git checkout, otherwise every file outside ignored folders.
function listFiles(root) {
  try {
    return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n').filter(Boolean);
  } catch {
    const out = [];
    const skip = new Set(['.git', 'node_modules', '.godot', 'build', 'coverage']);
    const walk = (d, rel) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (skip.has(e.name)) continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(d, e.name), r);
        else out.push(r);
      }
    };
    walk(root, '');
    return out;
  }
}

function run(root, env = process.env) {
  const read = (f) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return undefined; } };
  const names = ['server/package.json', 'server/src/version.ts', `${ADDON}/plugin.cfg`, `${ADDON_COPY}/plugin.cfg`,
    'CHANGELOG.md', 'docker-compose.yml', 'tools/fetch_godot_deps.sh', 'README.md', 'LICENSE', '.gitattributes', `${ADDON}/README.md`, `${ADDON}/LICENSE`, 'NOTICE', `${ADDON}/NOTICE`, 'server/local.yml', '.env.example', 'docs/configuration.md'];
  const files = Object.fromEntries(names.map((n) => [n, read(n)]));
  const all = listFiles(root);
  // Fetched third-party addons are not ours to check.
  const md = all.filter((f) => f.endsWith('.md') && !/addons\/(gut|com\.heroiclabs\.nakama)\//.test(f));
  const markdown = Object.fromEntries(md.map((f) => [f, read(f) || '']));
  // A link must point at a file that will be in the repository (or a folder holding one),
  // not one that only exists locally (ignored builds, fetched addons, .env).
  const known = new Set(all);
  for (const f of all) {
    for (let d = path.posix.dirname(f); d !== '.'; d = path.posix.dirname(d)) known.add(d);
  }
  const exists = (p) => known.has(p.replace(/\/$/, ''));
  return [
    ['versions', checkVersions(files)],
    ['pins', checkPins(files)],
    ['links', checkLinks(markdown, exists)],
    ['limits', checkLimits(files['README.md'])],
    ['license', checkLicense(files['LICENSE'], files[`${ADDON}/LICENSE`]).concat(checkNotice(files['NOTICE'], files[`${ADDON}/NOTICE`]))],
    ['wip', checkWip({ 'README.md': files['README.md'], [`${ADDON}/README.md`]: files[`${ADDON}/README.md`] })],
    ['line endings', checkAttributes(files['.gitattributes'])],
    ['sessions', checkSessions(files['server/local.yml'])],
    ['env', checkEnv(files['docker-compose.yml'], files['.env.example'], files['docs/configuration.md'])],
    // The Asset Library loads the icon from GitHub, so it must be in the repository, not only on disk.
    ['icon', all.includes('docs/icon.png') ? checkIcon(fs.readFileSync(path.join(root, 'docs/icon.png'))) : ['docs/icon.png is missing']],
    // The Asset Store listing uploads this thumbnail; like the icon, it must not be gitignored.
    ['thumbnail', all.includes('docs/thumbnail.png') ? checkThumbnail(fs.readFileSync(path.join(root, 'docs/thumbnail.png'))) : ['docs/thumbnail.png is missing']],
    ['tag', checkTag(env, ((files['server/package.json'] || '').match(/"version"\s*:\s*"([^"]+)"/) || [])[1])],
    ['addon copy', checkAddonCopy(readTree(path.join(root, ADDON)), readTree(path.join(root, ADDON_COPY)))],
  ];
}

function main(argv = process.argv.slice(2), log = console.log) {
  const root = path.resolve(argv[0] || path.join(__dirname, '..'));
  let failed = 0;
  for (const [name, errors] of run(root)) {
    if (errors.length === 0) log(`ok   ${name}`);
    for (const e of errors) { log(`FAIL ${name}: ${e}`); failed++; }
  }
  log(failed ? `${failed} problem(s)` : 'release check passed');
  return failed ? 1 : 0;
}

if (require.main === module) process.exitCode = main();

module.exports = { section, slug, anchors, checkVersions, checkPins, checkLinks, checkLimits, checkLicense, checkNotice, checkIcon, checkThumbnail, checkWip, checkAttributes, checkSessions, checkEnv, checkTag, checkAddonCopy, readTree, listFiles, run, main };
