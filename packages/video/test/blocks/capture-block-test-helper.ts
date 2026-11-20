import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildTimelinePlan,
  compile,
  getBlock,
  instantiate,
  utf8ByteLength,
} from '../../src/index.js';
import { TEST_HASH_BLOCK } from './blocks-fixtures.js';

export const VIDEO_PKG_ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url));
export const BLOCKS_SRC_DIR = join(VIDEO_PKG_ROOT, 'src', 'blocks');
export const BLOCKS_GOLDEN_DIR = join(VIDEO_PKG_ROOT, 'test', 'blocks', 'golden');

export const GOLDEN_PROGRESS_STEPS = [
  { key: '000', label: '0%', progress: 0 },
  { key: '050', label: '50%', progress: 0.5 },
  { key: '100', label: '100%', progress: 1 },
] as const;

export const CAPTURE_WIDTH = 1920;
export const CAPTURE_HEIGHT = 1080;
export const CAPTURE_FPS = 30;
export const PREVIEW_WIDTH_PX = 320;
export const PREVIEW_HEIGHT_PX = 180;
export const MAX_PREVIEW_BYTES = 30 * 1024;
export const MAX_GOLDEN_DIFF_RATIO = 0.005;

export function progressToCaptureTimeSec(progress: number, durF: number, fps: number): number {
  const safeFps = Math.max(1, fps);
  const safeDurF = Math.max(1, durF);
  const durationSec = safeDurF / safeFps;
  const lastFrameSec = Math.max(0, (safeDurF - 1) / safeFps);
  const clamped = Math.min(lastFrameSec, Math.max(0, progress * durationSec));
  return Math.round(clamped * 10_000) / 10_000;
}

export function injectExecMediaCsp(html: string): string {
  if (html.includes('exec-studio:') && !html.includes('execmedia:')) {
    return html.replaceAll('exec-studio:', 'exec-studio: execmedia:');
  }
  return html;
}

export function compileBlockCapturePage(blockId: string): {
  html: string;
  width: number;
  height: number;
  fps: number;
  durF: number;
} {
  const meta = getBlock(blockId);
  if (!meta) {
    throw new Error(`Unknown motion block "${blockId}"`);
  }
  const durF = Math.max(1, Math.round((meta.defaultMs / 1000) * CAPTURE_FPS));
  const inst = instantiate(blockId, {}, { width: CAPTURE_WIDTH, height: CAPTURE_HEIGHT });
  const plan = buildTimelinePlan({
    settings: { width: CAPTURE_WIDTH, height: CAPTURE_HEIGHT, fps: CAPTURE_FPS },
    tracks: [
      {
        id: 'trk_capture',
        kind: 'motion',
        name: 'Motion',
        order: 0,
        muted: false,
        locked: false,
        gainDb: 0,
      },
    ],
    clips: [
      {
        id: 'mot_capture',
        type: 'motion',
        track: 'trk_capture',
        start: 0,
        dur: durF,
        blockId,
        source: { hash: TEST_HASH_BLOCK, ext: 'html', bytes: utf8ByteLength(inst.html) },
        revision: 1,
        params: inst.params,
        paramDefs: inst.paramDefs,
        assets: {},
        scope: meta.scope,
      },
    ],
  });

  const compiled = compile(plan, {
    mode: 'export',
    target: 'capture',
    motionFragments: { [TEST_HASH_BLOCK]: inst.html },
    resolveMedia: (src) => `assets/${src.hash}.${src.ext}`,
    resolveVendor: (name) =>
      `vendor/${name === 'kit' ? 'exec-kit.iife.js' : name === 'gsap' ? 'gsap.min.js' : 'hf-runtime.iife.js'}`,
  });

  return {
    html: injectExecMediaCsp(compiled.html),
    width: CAPTURE_WIDTH,
    height: CAPTURE_HEIGHT,
    fps: CAPTURE_FPS,
    durF,
  };
}

function newestSwiftSourceMtimeMs(): number {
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

export function ensureExecMediaBinary(): { binPath: string; cleanup: () => void } {
  const stagedBin = join(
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
  if (existsSync(stagedBin) && statSync(stagedBin).mtimeMs >= newestSwiftSourceMtimeMs()) {
    return { binPath: stagedBin, cleanup: () => {} };
  }

  const tempDir = realpathSync(mkdtempSync(join(tmpdir(), 'exec-media-bin-')));
  const appOut = join(tempDir, 'exec-media.app');
  const buildScript = join(REPO_ROOT, 'scripts', 'build', 'build-exec-media.mjs');
  execFileSync(process.execPath, [buildScript, '--output', appOut, '--development'], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120_000,
  });
  return {
    binPath: join(appOut, 'Contents', 'MacOS', 'exec-media'),
    cleanup: () => rmSync(tempDir, { recursive: true, force: true }),
  };
}

export function captureBlockFramesAtProgress(
  binPath: string,
  blockId: string,
  progresses: readonly number[],
  maxWidth = PREVIEW_WIDTH_PX,
): Buffer[] {
  const compiled = compileBlockCapturePage(blockId);
  const jobDir = realpathSync(mkdtempSync(join(tmpdir(), `exec-block-cap-${blockId}-`)));
  try {
    const pageDir = join(jobDir, 'page');
    const vendorDir = join(pageDir, 'vendor');
    const outDir = join(jobDir, 'frames');
    mkdirSync(vendorDir, { recursive: true, mode: 0o700 });
    mkdirSync(outDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(pageDir, 'index.html'), compiled.html, { mode: 0o600 });

    const assets: Record<string, string> = {};
    for (const file of ['hf-runtime.iife.js', 'gsap.min.js', 'exec-kit.iife.js']) {
      const src = join(VIDEO_PKG_ROOT, 'vendor', file);
      const dst = join(vendorDir, file);
      copyFileSync(src, dst);
      assets[`vendor/${file}`] = dst;
    }

    const times = progresses.map((p) => progressToCaptureTimeSec(p, compiled.durF, compiled.fps));
    const reqPath = join(jobDir, 'request.json');
    const resPath = join(jobDir, 'result.json');
    const payload = {
      v: 1,
      mode: 'capture',
      roots: [jobDir],
      jobDir,
      outDir,
      page: pageDir,
      assets,
      width: compiled.width,
      height: compiled.height,
      fps: compiled.fps,
      jobs: [{ kind: 'frames', times, outDir, maxWidth }],
    };
    writeFileSync(reqPath, JSON.stringify(payload), { mode: 0o600 });

    execFileSync(binPath, ['capture', '--request', reqPath, '--result', resPath], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    });

    const parsed = JSON.parse(readFileSync(resPath, 'utf8')) as {
      ok?: boolean;
      frames?: string[];
      message?: string;
    };
    if (!parsed.ok || !Array.isArray(parsed.frames) || parsed.frames.length !== progresses.length) {
      throw new Error(`exec-media capture failed for "${blockId}": ${JSON.stringify(parsed)}`);
    }
    return parsed.frames.map((framePath) => readFileSync(framePath));
  } finally {
    rmSync(jobDir, { recursive: true, force: true });
  }
}
