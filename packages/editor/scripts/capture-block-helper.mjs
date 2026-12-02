import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXEC_MEDIA_BUILD_TIMEOUT_MS } from '../../../scripts/build/build-exec-media.mjs';

export const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const VIDEO_ROOT = join(SCRIPT_DIR, '..');
export const REPO_ROOT = join(VIDEO_ROOT, '..', '..');
export const BLOCKS_DIR = join(VIDEO_ROOT, 'src', 'blocks');
const TSC_BIN = join(VIDEO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

export const CAPTURE_WIDTH = 1920;
export const CAPTURE_HEIGHT = 1080;
export const CAPTURE_FPS = 30;
export const PREVIEW_WIDTH = 320;
export const MAX_PREVIEW_BYTES = 30 * 1024;
/** Smooth gradients do not compress as PNG, so the background family gets a larger thumbnail budget. */
export const MAX_BACKGROUND_PREVIEW_BYTES = 64 * 1024;
export const previewBudget = (meta) => (meta.family === 'background' ? MAX_BACKGROUND_PREVIEW_BYTES : MAX_PREVIEW_BYTES);
export const previewProgress = (id) => (id === 'transition-wipe-bar' ? 0.35 : id === 'ui-demo' ? 0.42 : 0.5);
const BLOCK_SOURCE_HASH = '7777777777777777777777777777777777777777';
export const EXEC_MEDIA_FALLBACK_BUILD_TIMEOUT_MS = EXEC_MEDIA_BUILD_TIMEOUT_MS + 30_000;

export function runTscBuild() {
  execFileSync(process.execPath, [TSC_BIN, '-b', 'tsconfig.build.json'], {
    cwd: VIDEO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
  });
}

function newestSwiftSourceMtimeMs() {
  const srcDir = join(REPO_ROOT, 'apps', 'desktop', 'native', 'exec-media', 'Sources');
  if (!existsSync(srcDir)) return 0;
  let maxMtime = 0;
  for (const name of readdirSync(srcDir)) {
    if (!name.endsWith('.swift')) continue;
    const mtime = statSync(join(srcDir, name)).mtimeMs;
    if (mtime > maxMtime) maxMtime = mtime;
  }
  return maxMtime;
}

export function resolveExecMediaBinary() {
  const staged = join(
    REPO_ROOT,
    'apps',
    'desktop',
    'src-tauri',
    'resources',
    'exec-media.app',
    'Contents',
    'MacOS',
    'exec-media',
  );
  if (existsSync(staged) && statSync(staged).mtimeMs >= newestSwiftSourceMtimeMs()) {
    return { binPath: staged, cleanup: () => {} };
  }
  const tempRoot = realpathSync(mkdtempSync(join(tmpdir(), 'exec-media-previews-bin-')));
  const appPath = join(tempRoot, 'exec-media.app');
  const buildScript = join(REPO_ROOT, 'scripts', 'build', 'build-exec-media.mjs');
  try {
    execFileSync(process.execPath, [buildScript, '--output', appPath, '--development'], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: EXEC_MEDIA_FALLBACK_BUILD_TIMEOUT_MS,
    });
  } catch (error) {
    rmSync(tempRoot, { recursive: true, force: true });
    throw error;
  }
  return {
    binPath: join(appPath, 'Contents', 'MacOS', 'exec-media'),
    cleanup: () => rmSync(tempRoot, { recursive: true, force: true }),
  };
}

function progressToCaptureSec(progress, durF, fps) {
  const safeFps = Math.max(1, fps);
  const safeDurF = Math.max(1, durF);
  const durationSec = safeDurF / safeFps;
  const lastFrameSec = Math.max(0, (safeDurF - 1) / safeFps);
  const clamped = Math.min(lastFrameSec, Math.max(0, progress * durationSec));
  return Math.round(clamped * 10_000) / 10_000;
}

export function injectExecMediaCsp(html, previewBackdrop = false) {
  let out = html;
  if (out.includes('exec-studio:') && !out.includes('execmedia:')) {
    out = out.replaceAll('exec-studio:', 'exec-studio: execmedia:');
  }
  if (previewBackdrop) {
    out = out.replace(
      '</head>',
      '  <style id="exec-preview-backdrop">html, body, #root { background: #0b1120 !important; }</style>\n</head>',
    );
  }
  return out;
}

export function writeAtomicFile(destPath, bytes) {
  mkdirSync(dirname(destPath), { recursive: true });
  const partPath = `${destPath}.part`;
  writeFileSync(partPath, bytes);
  renameSync(partPath, destPath);
}

export function captureBlockFrames(videoPkg, binPath, meta, progresses, { previewBackdrop = false } = {}) {
  const durF = Math.max(1, Math.round((meta.defaultMs / 1000) * CAPTURE_FPS));
  const inst = videoPkg.instantiate(meta.id, {}, { width: CAPTURE_WIDTH, height: CAPTURE_HEIGHT });
  const plan = videoPkg.buildTimelinePlan({
    settings: { width: CAPTURE_WIDTH, height: CAPTURE_HEIGHT, fps: CAPTURE_FPS },
    tracks: [
      { id: 'trk_capture', kind: 'motion', name: 'Motion', order: 0, muted: false, locked: false, gainDb: 0 },
    ],
    clips: [
      {
        id: 'mot_capture',
        type: 'motion',
        track: 'trk_capture',
        start: 0,
        dur: durF,
        blockId: meta.id,
        source: { hash: BLOCK_SOURCE_HASH, ext: 'html', bytes: videoPkg.utf8ByteLength(inst.html) },
        revision: 1,
        params: inst.params,
        paramDefs: inst.paramDefs,
        assets: {},
        scope: meta.scope,
      },
    ],
  });

  const compiled = videoPkg.compile(plan, {
    mode: 'export',
    target: 'capture',
    motionFragments: { [BLOCK_SOURCE_HASH]: inst.html },
    resolveMedia: (src) => `assets/${src.hash}.${src.ext}`,
    resolveVendor: (name) =>
      `vendor/${name === 'kit' ? 'exec-kit.iife.js' : name === 'gsap' ? 'gsap.min.js' : 'hf-runtime.iife.js'}`,
  });

  const jobDir = realpathSync(mkdtempSync(join(tmpdir(), `exec-preview-${meta.id}-`)));
  try {
    const pageDir = join(jobDir, 'page');
    const vendorDir = join(pageDir, 'vendor');
    const outDir = join(jobDir, 'frames');
    mkdirSync(vendorDir, { recursive: true, mode: 0o700 });
    mkdirSync(outDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(pageDir, 'index.html'), injectExecMediaCsp(compiled.html, previewBackdrop), {
      mode: 0o600,
    });

    const assets = {};
    for (const file of ['hf-runtime.iife.js', 'gsap.min.js', 'exec-kit.iife.js']) {
      const src = join(VIDEO_ROOT, 'vendor', file);
      const dst = join(vendorDir, file);
      copyFileSync(src, dst);
      assets[`vendor/${file}`] = dst;
    }

    const times = progresses.map((p) => progressToCaptureSec(p, durF, CAPTURE_FPS));
    const reqPath = join(jobDir, 'request.json');
    const resPath = join(jobDir, 'result.json');
    writeFileSync(
      reqPath,
      JSON.stringify({
        v: 1,
        mode: 'capture',
        roots: [jobDir],
        jobDir,
        outDir,
        page: pageDir,
        assets,
        width: CAPTURE_WIDTH,
        height: CAPTURE_HEIGHT,
        fps: CAPTURE_FPS,
        jobs: [{ kind: 'frames', times, outDir, maxWidth: PREVIEW_WIDTH }],
      }),
      { mode: 0o600 },
    );

    execFileSync(binPath, ['capture', '--request', reqPath, '--result', resPath], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    });

    const result = JSON.parse(readFileSync(resPath, 'utf8'));
    if (!result.ok || !Array.isArray(result.frames) || result.frames.length !== progresses.length) {
      throw new Error(`Capture failed for block "${meta.id}": ${JSON.stringify(result)}`);
    }
    return result.frames.map((framePath) => readFileSync(framePath));
  } finally {
    rmSync(jobDir, { recursive: true, force: true });
  }
}
