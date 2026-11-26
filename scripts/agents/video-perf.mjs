#!/usr/bin/env node
// Opt-in Canvas Video budget measurement (`agent-verify --only video-perf`), rows P1 to P16 of
// planning/technical-prds/2026-11-17-canvas-video/10-performance-tests-acceptance.md.
// phys_footprint and RSS are separate columns and are never summed. A row that needs hardware or an
// interactive packaged-app session this run did not have is `unverified` with the exact reason, never a guess.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const flag = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const soakN = Number(flag('--soak', '50'));
const date = new Date().toISOString().slice(0, 10);
const outDir = path.resolve(flag('--out', path.join(root, 'planning/verification/canvas-video/perf')));
const helper = path.join(root, 'apps/desktop/src-tauri/resources/exec-media.app/Contents/MacOS/exec-media');
const MB = 1024 * 1024;
const rows = {};
const row = (id, scenario, budget, data) => { rows[id] = { scenario, budget, ...data }; };
const unverified = (id, scenario, budget, reason) => row(id, scenario, budget, { status: 'unverified', reason });
const sh = (cmd, argv, options = {}) => spawnSync(cmd, argv, { encoding: 'utf8', cwd: root, maxBuffer: 64 * MB, ...options });

/** Runs a command under /usr/bin/time -l and returns wall seconds, phys_footprint MB and RSS MB (separate). */
function timed(argv, { cancelAfterMs } = {}) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const child = spawn('/usr/bin/time', ['-l', ...argv], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    let cancelledAt = null;
    if (cancelAfterMs) setTimeout(() => { cancelledAt = process.hrtime.bigint(); sh('/usr/bin/pkill', ['-TERM', '-x', 'exec-media']); }, cancelAfterMs);
    child.on('close', (code) => {
      const end = process.hrtime.bigint();
      const grab = (label) => Number(new RegExp(`(\\d+)\\s+${label}`).exec(stderr)?.[1] ?? NaN);
      resolve({
        code, wallS: Number(end - started) / 1e9,
        cancelToExitS: cancelledAt ? Number(end - cancelledAt) / 1e9 : null,
        physFootprintMb: grab('peak memory footprint') / MB, rssMb: grab('maximum resident set size') / MB,
      });
    });
  });
}

function writeRequest(dir, name, body) {
  const file = path.join(dir, `${name}.req.json`);
  writeFileSync(file, JSON.stringify(body));
  return [file, path.join(dir, `${name}.res.json`)];
}
const exportBody = (dir, clip, seconds, out) => ({
  v: 1, mode: 'export', roots: [dir], jobDir: path.join(dir, 'job'), outDir: dir, name: out,
  settings: { width: 1920, height: 1080, fps: 30, videoKbps: 8000, audioKbps: 192, keyframeSec: 2 }, durationF: seconds * 30,
  visual: [{ id: 'c1', track: 0, kind: 'video', path: clip, startF: 0, durF: seconds * 30, inMs: 0, speed: 1, fit: 'cover' }],
  overlays: [], audio: [],
});
const left = (dir) => readdirSync(dir).filter((n) => n.includes('.part'));

async function helperRows() {
  if (!existsSync(helper)) {
    for (const id of ['P6', 'P8', 'P12']) unverified(id, 'helper row', '-', 'exec-media is not staged; run scripts/build/stage-exec-media.mjs');
    return;
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'video-perf-'));
  try {
    mkdirSync(path.join(dir, 'job'));
    const gen = path.join(dir, 'gen');
    if (sh('/usr/bin/xcrun', ['swiftc', '-O', path.join(root, 'scripts/agents/video-perf-fixture.swift'), '-o', gen]).status !== 0) throw new Error('fixture generator failed to compile');
    for (const [file, w, h, s] of [['c1080.mp4', 1920, 1080, 60], ['c4k.mp4', 3840, 2160, 10]]) {
      if (sh(gen, [path.join(dir, file), String(w), String(h), String(s), '30']).status !== 0) throw new Error(`fixture ${file} failed`);
    }
    const [req, res] = writeRequest(dir, 'p6', exportBody(dir, path.join(dir, 'c1080.mp4'), 60, 'p6.mp4'));
    const p6 = await timed([helper, 'export', '--request', req, '--result', res]);
    row('P6', 'Export, 60 s 1080p, no motion, real exec-media (release, ad hoc signed)', 'helper phys_footprint <= 220 MB, wall <= 60 s',
      { status: 'measured', ...p6, pass: p6.code === 0 && p6.physFootprintMb <= 220 && p6.wallS <= 60, partLeft: left(dir),
        note: 'whole-app +0.4 GB needs the packaged app: unverified' });
    const [reqC, resC] = writeRequest(dir, 'p8', exportBody(dir, path.join(dir, 'c1080.mp4'), 60, 'p8.mp4'));
    const p8 = await timed([helper, 'export', '--request', reqC, '--result', resC], { cancelAfterMs: 1500 });
    row('P8', 'Cancel (SIGTERM) mid-export, Encoding state', 'helper gone and temp removed within 2 s',
      { status: 'measured', cancelToExitS: p8.cancelToExitS, pass: p8.cancelToExitS !== null && p8.cancelToExitS < 2 && left(dir).length === 0,
        partLeft: left(dir), note: 'other states are covered by run_cancel_tests (test-asserted)' });
    const proxyDir = path.join(dir, 'proxy');
    mkdirSync(proxyDir);
    const [reqP, resP] = writeRequest(dir, 'p12', { v: 1, roots: [dir], jobDir: path.join(dir, 'job'), outDir: proxyDir, recipe: 'proxy-v1', path: path.join(dir, 'c4k.mp4'), out: path.join(proxyDir, 'proxy.mp4') });
    const p12 = await timed([helper, 'derive', '--request', reqP, '--result', resP]);
    row('P12', 'Derive proxy-v1 of a 4K clip', 'helper phys_footprint <= 80 MB',
      { status: 'measured', ...p12, pass: p12.code === 0 && p12.physFootprintMb <= 80, partLeft: left(proxyDir), note: 'background QoS and pause-while-exporting are test-asserted (Swift DeriveTests, derive/tests.rs)' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function soakRows() {
  const out = path.join(tmpdir(), `video-soak-${process.pid}.json`);
  const run = sh('cargo', ['test', '--bins', 'fifty_real_exports', '--', '--ignored', '--nocapture'],
    { cwd: path.join(root, 'apps/desktop/src-tauri'), env: { ...process.env, EXEC_VIDEO_SOAK_N: String(soakN), EXEC_VIDEO_SOAK_OUT: out } });
  const report = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null;
  if (!report) { row('SOAK', `${soakN} fixture exports`, '>= 99% success, 0 leftovers', { status: 'failed', reason: run.stderr.slice(-400) }); return; }
  rmSync(out, { force: true });
  const col = (key) => report.samples.map((s) => s[key]).sort((a, b) => a - b);
  const stat = (key) => { const v = col(key); return { median: +v[Math.floor(v.length / 2)].toFixed(1), max: +v.at(-1).toFixed(1) }; };
  const pass = report.ok * 100 >= report.n * 99 && report.leftovers.length === 0 && report.videoTmpEntriesLeft === 0;
  row('SOAK', `${report.n} real exports (320x240, motion span, WebKit capture)`, '>= 99% success, 0 leftover helpers, .part files or job dirs',
    { status: 'measured', ok: report.ok, n: report.n, failures: report.failures, leftovers: report.leftovers, pass });
  const helperFp = stat('helperPhysFootprintMb'), helperRss = stat('helperRssMb'), webkit = stat('webkitFootprintDeltaMb');
  row('P7', 'Export with motion: helper and WebKit helpers (soak)', 'helper <= 200 MB, WebKit helpers <= 330 MB',
    { status: 'measured', helperPhysFootprintMb: helperFp, helperRssMb: helperRss, webkitHelpersPhysFootprintDeltaMb: webkit,
      pass: helperFp.max <= 200 && webkit.max <= 330, note: 'WebKit column is system-wide against the pre-run baseline; other WebKit apps add noise. CPU 2.5 s for 5 s capture: unverified' });
  row('P13', 'Motion check', 'helper <= 200 MB, WebKit helpers <= 330 MB, exits when done',
    { status: 'measured', helperPhysFootprintMb: helperFp, webkitHelpersPhysFootprintDeltaMb: webkit, pass: helperFp.max <= 200 && webkit.max <= 330,
      note: 'measured through the export capture path (same capture engine); typical <10 s: wall of the soak is 2-3 s per export' });
}

function asserted(id, scenario, budget, cmd, argv, cwd = root) {
  const r = sh(cmd, argv, { cwd });
  row(id, scenario, budget, { status: 'test-asserted', pass: r.status === 0, command: `${cmd} ${argv.join(' ')}`, ...(r.status === 0 ? {} : { tail: (r.stdout + r.stderr).slice(-400) }) });
}
function sizes() {
  const app = path.join(root, 'apps/desktop/src-tauri/resources/exec-media.app/Contents/MacOS/exec-media');
  const bytes = existsSync(app) ? statSync(app).size : NaN;
  const bad = sh('/usr/bin/find', [path.join(root, 'apps/desktop/src-tauri/resources'), '-iname', '*ffmpeg*', '-o', '-iname', '*chrome*']).stdout.trim();
  row('P15', 'Installer additions', 'helper < 512 KiB, no ffmpeg, no Chrome pack',
    { status: 'measured', helperBytes: bytes, helperKib: +(bytes / 1024).toFixed(1), pass: bytes < 512 * 1024 && bad === '', ffmpegOrChrome: bad === '' ? 'none' : bad,
      note: 'vendored asset size is enforced by packages/editor vendor:check' });
}

const ui = path.join(root, 'apps/desktop');
const vitest = (files) => ['vitest', 'run', ...files];
await helperRows();
soakRows();
sizes();
asserted('P1', 'Cold boot and a canvas with no timeline', '+0 MB, 0 processes, 0 timers, no video chunk', 'npx', vitest(['ui/features/studio/__tests__/lazy-chunk-boundaries.test.ts', 'ui/features/studio/__tests__/video-performance-probe.test.ts']), ui);
asserted('P2/P5/P10/P11', 'Idle handles, audio and media element counts, DOM and bitmap bounds', '0 rAF/timers idle; <=1 audio; <=2 live media; <=60 clip nodes; <=16 MB bitmaps', 'npx', vitest(['ui/features/studio/timeline/__tests__/timeline-virtualization-and-cache.test.tsx', 'ui/features/studio/__tests__/video-performance-probe.test.ts']), ui);
asserted('P9', 'Audio download streaming heap', 'gateway heap < 8 MB over a 200 MB fake upstream', 'go', ['test', './internal/media/', '-run', 'TestAudioHandler200MBStreamingHeapBound'], path.join(root, 'services/api'));
asserted('P16', 'Derived cache cap', '<= 2 GiB, oldest first', 'cargo', ['test', '--bins', 'derive::evict'], path.join(root, 'apps/desktop/src-tauri'));
unverified('P3', 'Preview, 4 layers, 1080p, 60 s playback (WebKit helpers)', 'WebKit helpers <= 85 MB over idle', 'needs the packaged app driven through an interactive signed-in session with real clips; run isolated-desktop-qa and record');
unverified('P4', 'Music generation of a 3 minute song', 'heap growth < 8 MB', 'needs a paid provider call; the streamed-to-disk path is bounded by P9');
unverified('P14', 'Everything closed', 'phys_footprint back within 20 MB after 10 s', 'needs the packaged app; the helper side is covered by SOAK (0 leftover helper processes)');
unverified('8GB', 'Export in Draft under 1.6 GB total on an 8 GB Mac', '< 1.6 GB', 'no 8 GB Mac is attached to this machine');
unverified('Intel', 'x86_64 helper and HEVC alpha fallback', '-', 'this machine is arm64 only');

mkdirSync(outDir, { recursive: true });
const failed = Object.entries(rows).filter(([, r]) => r.pass === false || r.status === 'failed').map(([id]) => id);
const hw = { model: sh('/usr/sbin/sysctl', ['-n', 'hw.model']).stdout.trim(), memGb: Number(sh('/usr/sbin/sysctl', ['-n', 'hw.memsize']).stdout) / 1024 ** 3, os: sh('/usr/bin/sw_vers', ['-productVersion']).stdout.trim(), arch: process.arch };
writeFileSync(path.join(outDir, `${date}.json`), `${JSON.stringify({ date, hw, soakN, rows, failed }, null, 2)}\n`);
process.stdout.write(`video-perf: ${Object.keys(rows).length} rows, failed: ${failed.length ? failed.join(', ') : 'none'}\n`);
process.exit(failed.length ? 1 : 0);
