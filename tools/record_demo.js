#!/usr/bin/env node
// Records docs/demo.gif from a scripted run of the demo against a local stack in dev mode.
//
//   GODOT=/path/to/godot node tools/record_demo.js [--port 7350] [--host 127.0.0.1]
//                                                  [--out docs/demo.gif] [--work DIR]
//
// Steps: recreate the recording account (fixed device, username demo_player), wait for second :02 of a fresh minute, seed 30 bot
// players with scores 1-15, then run the demo in Movie Maker mode (`--record`) so the
// round, the per-minute reset, the reward claim and the daily claim all land in one take.
// The Director prints `SEGMENT name frame wall_ms` lines; the wait for the reset is sped
// up to about 5 s and the result is encoded as a GIF. Needs a display (Movie Maker can't
// run headless) and ffmpeg/ffprobe on PATH (or FFMPEG/FFPROBE set).
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { seed, parseArgs: parseSeedArgs } = require('./seed_players');

const FPS = 30;
const GIF_FPS = 12;
const GIF_WIDTH = 640;
const WAIT_TARGET_SECONDS = 5;
const MAX_FRAMES = 4000;
const MAX_GIF_BYTES = 10 * 1024 * 1024;
const ALIGN_SECOND = 2;
const DEMO_DEVICE = 'demo-recording-player-01';
const SEGMENT_ORDER = ['start', 'round', 'panel', 'wait_start', 'wait_end', 'end'];

function parseArgs(argv) {
  const opts = { host: '127.0.0.1', port: 7350, out: path.join(__dirname, '..', 'docs', 'demo.gif'), work: path.join(os.tmpdir(), 'season-kit-recording') };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (value === undefined) throw new Error('missing value for ' + key);
    if (key === '--port') {
      opts.port = Number(value);
      if (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535) throw new Error('--port must be 1 to 65535');
    } else if (key === '--host') opts.host = value;
    else if (key === '--out') opts.out = path.resolve(value);
    else if (key === '--work') opts.work = path.resolve(value);
    else throw new Error('unknown argument: ' + key);
  }
  return opts;
}

// Milliseconds to wait so the run starts at second ALIGN_SECOND of a minute. Starting
// later than that in the current minute waits for the next one.
function msUntilAligned(nowMs) {
  const intoMinute = nowMs % 60000;
  const target = ALIGN_SECOND * 1000;
  return intoMinute <= target ? target - intoMinute : 60000 - intoMinute + target;
}

// The end of the per-minute season period containing nowMs, in unix seconds.
function periodEnd(nowMs) {
  return Math.floor(nowMs / 60000) * 60 + 60;
}

// {name: frame} from the Director's output. Later duplicates win; malformed lines are ignored.
function parseSegments(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^SEGMENT (\w+) (\d+) (\d+)\s*$/.exec(line);
    if (m) out[m[1]] = Number(m[2]);
  }
  return out;
}

// Throws unless every segment is present, in order, and within the video.
function checkSegments(segments, totalFrames) {
  let prev = -1;
  for (const name of SEGMENT_ORDER) {
    if (!(name in segments)) throw new Error('missing SEGMENT ' + name);
    if (segments[name] < prev) throw new Error(`SEGMENT ${name} (${segments[name]}) is before the previous one (${prev})`);
    prev = segments[name];
  }
  if (segments.end > totalFrames) throw new Error(`SEGMENT end (${segments.end}) is past the last video frame (${totalFrames})`);
  if (totalFrames > MAX_FRAMES) throw new Error(`the recording has ${totalFrames} frames, more than ${MAX_FRAMES}`);
}

// Speed-up for the wait segment so it lasts about WAIT_TARGET_SECONDS; never slows down.
function chooseSpeedup(waitFrames, fps = FPS, targetSeconds = WAIT_TARGET_SECONDS) {
  if (!(waitFrames > 0)) return 1;
  return Math.max(1, Math.round((waitFrames / fps / targetSeconds) * 100) / 100);
}

// Length in seconds of the edited video.
function editedSeconds(segments, totalFrames, factor, fps = FPS) {
  const before = segments.wait_start;
  const wait = segments.wait_end - segments.wait_start;
  const after = Math.min(totalFrames, segments.end) - segments.wait_end;
  return (before + wait / factor + after) / fps;
}

// ffmpeg filter_complex: normal speed, sped-up wait, normal speed, then a GIF palette.
function buildFilter(segments, factor, { width = GIF_WIDTH, gifFps = GIF_FPS } = {}) {
  const a = segments.wait_start;
  const b = segments.wait_end;
  const e = segments.end;
  return [
    '[0:v]split=3[v0][v1][v2]',
    `[v0]trim=start_frame=0:end_frame=${a},setpts=PTS-STARTPTS[p0]`,
    `[v1]trim=start_frame=${a}:end_frame=${b},setpts=(PTS-STARTPTS)/${factor}[p1]`,
    `[v2]trim=start_frame=${b}:end_frame=${e},setpts=PTS-STARTPTS[p2]`,
    `[p0][p1][p2]concat=n=3:v=1:a=0,fps=${gifFps},scale=${width}:-1:flags=lanczos,split[s0][s1]`,
    '[s0]palettegen=max_colors=128:stats_mode=diff[pal]',
    '[s1][pal]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
  ].join(';');
}

// --- I/O ---------------------------------------------------------------

async function api(base, method, p, { token, body, serverKey = 'defaultkey' } = {}) {
  const headers = { 'Content-Type': 'application/json', Authorization: token ? 'Bearer ' + token : 'Basic ' + Buffer.from(serverKey + ':').toString('base64') };
  const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, text };
}

// A brand-new account on the fixed device: the old one (and its gold, rewards and daily
// streak from earlier takes) is deleted first, so every take starts at 0 gold.
// Refuses to touch a server that isn't in dev mode: deleting the account and seeding bots
// would otherwise land on a real leaderboard.
async function prepareAccount(base) {
  const login = () => api(base, 'POST', '/v2/account/authenticate/device?create=true', { body: { id: DEMO_DEVICE } });
  const old = await login();
  if (old.status !== 200) throw new Error(`can't log in at ${base}: HTTP ${old.status} ${old.text}`);
  const dev = await api(base, 'POST', '/v2/rpc/dev_set_day_offset', { token: old.json.token, body: JSON.stringify({ days: 0 }) });
  if (dev.status !== 200) throw new Error(`${base} is not running with DEV_MODE=true (dev_set_day_offset: HTTP ${dev.status}); refusing to delete accounts or seed bots there`);
  const del = await api(base, 'DELETE', '/v2/account', { token: old.json.token });
  if (del.status !== 200) throw new Error('could not delete the previous recording account: HTTP ' + del.status);
  const auth = await login();
  if (auth.status !== 200) throw new Error(`can't log in at ${base}: HTTP ${auth.status} ${auth.text}`);
  const renamed = await api(base, 'PUT', '/v2/account', { token: auth.json.token, body: { username: 'demo_player' } });
  if (renamed.status !== 200) console.log('note: could not set username demo_player (HTTP ' + renamed.status + ')');
}

function runGodot(godot, args, logFile) {
  return new Promise((resolve, reject) => {
    const child = spawn(godot, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const log = fs.createWriteStream(logFile);
    const onData = (d) => {
      out += d;
      log.write(d);
      for (const line of String(d).split('\n')) if (/^(SEGMENT|RECORD)/.test(line)) console.log('  ' + line);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', (d) => log.write(d));
    child.on('error', reject);
    child.on('close', (code) => { log.end(); resolve({ code, out }); });
  });
}

function frameCount(ffprobe, file) {
  const r = spawnSync(ffprobe, ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ffprobe failed: ' + r.stderr);
  return Number(r.stdout.trim());
}

async function main(argv) {
  const opts = parseArgs(argv);
  const godot = process.env.GODOT;
  if (!godot) throw new Error('set GODOT to the Godot executable');
  const ffmpeg = process.env.FFMPEG || 'ffmpeg';
  const ffprobe = process.env.FFPROBE || 'ffprobe';
  const base = `http://${opts.host}:${opts.port}`;
  fs.mkdirSync(opts.work, { recursive: true });

  await prepareAccount(base);
  console.log('fresh recording account ready');

  const wait = msUntilAligned(Date.now());
  console.log(`waiting ${Math.round(wait / 1000)} s for a fresh season period`);
  await new Promise((r) => setTimeout(r, wait));
  const seeded = await seed({ ...parseSeedArgs(['--count', '30', '--min', '1', '--max', '15']), url: base }, fetch);
  if (seeded.failures.length) throw new Error('seeding failed: ' + seeded.failures.slice(0, 3).join('; '));
  const expectEndsAt = periodEnd(Date.now());
  console.log(`seeded ${seeded.players} players; this period ends at ${expectEndsAt}`);

  const video = path.join(opts.work, 'demo.avi');
  fs.rmSync(video, { force: true });
  const demo = path.join(__dirname, '..', 'demo', 'gold_rush_lite');
  const run = await runGodot(godot, [
    '--path', demo, '--write-movie', video, '--fixed-fps', String(FPS), '--',
    '--record', '--autoplay', '--round-seconds=20', '--rng-seed=3', `--device-id=${DEMO_DEVICE}`,
    '--username=demo_player', `--expect-ends-at=${expectEndsAt}`, `--host=${opts.host}`, `--port=${opts.port}`,
  ], path.join(opts.work, 'godot.log'));
  if (run.code !== 0 || !/RECORD PASS/.test(run.out)) throw new Error(`the recording run failed (exit ${run.code}); see ${path.join(opts.work, 'godot.log')}`);

  const segments = parseSegments(run.out);
  const total = frameCount(ffprobe, video);
  checkSegments(segments, total);
  const factor = chooseSpeedup(segments.wait_end - segments.wait_start);
  const seconds = editedSeconds(segments, total, factor);
  console.log(`${total} frames; wait sped up ${factor}x; edited length ${seconds.toFixed(1)} s`);
  if (seconds < 30 || seconds > 60) throw new Error(`edited length ${seconds.toFixed(1)} s is outside 30-60 s`);

  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  for (const width of [GIF_WIDTH, 560, 480]) {
    const enc = spawnSync(ffmpeg, ['-y', '-v', 'error', '-i', video, '-filter_complex', buildFilter(segments, factor, { width }), opts.out], { encoding: 'utf8' });
    if (enc.status !== 0) throw new Error('ffmpeg failed: ' + enc.stderr);
    const size = fs.statSync(opts.out).size;
    console.log(`${opts.out}: ${(size / 1048576).toFixed(1)} MB at ${width} px`);
    if (size <= MAX_GIF_BYTES) return 0;
  }
  throw new Error('the GIF is over 10 MB even at 480 px');
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error('error: ' + e.message); process.exit(1); });
}

module.exports = { prepareAccount, parseArgs, msUntilAligned, periodEnd, parseSegments, checkSegments, chooseSpeedup, editedSeconds, buildFilter, SEGMENT_ORDER, MAX_FRAMES };
