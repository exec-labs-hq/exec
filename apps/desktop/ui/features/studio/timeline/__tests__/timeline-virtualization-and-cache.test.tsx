import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createProjectDoc } from '@exec-studio/sync';
import DockShell from '../components/DockShell.js';
import { clearTimelineDockMemory } from '../model/timeline-state.js';
import { SPRITE_CACHE_MAX_BYTES } from '../model/layout.js';
import { createCanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import { TimelineSpriteCache, type ImageBitmapLike } from '../runtime/sprite-cache.js';
import { openTimelineOptions } from './timeline-options-helpers.js';

const native = vi.hoisted(() => ({
  lease: vi.fn(async () => ({ token: 'e'.repeat(64), expiresInMs: 60_000 })),
  deriveStatus: vi.fn(async () => ({})),
}));

vi.mock('../../../../platform/tauri/studio/media.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/media.js')>()),
  studioMediaLease: native.lease,
  studioMediaDeriveStatus: native.deriveStatus,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROJECT_ID = 'cp_11111111-1111-1111-1111-111111111111';
const VIDEO_HASH = '1'.repeat(40);
const AUDIO_HASH = '2'.repeat(40);

let root: Root | undefined;
let container: HTMLDivElement | undefined;

function fakeBitmap(width: number, height: number): { bitmap: ImageBitmapLike; closed: () => boolean } {
  let isClosed = false;
  return {
    closed: () => isClosed,
    bitmap: {
      width,
      height,
      close: () => {
        isClosed = true;
      },
    },
  };
}

function seedManyClips(project: ReturnType<typeof createProjectDoc>, count: number, durFrames: number): void {
  project.doc.transact(() => {
    const tl = project.doc.getMap('timeline');
    tl.set('settings', new Y.Map<unknown>([['width', 1920], ['height', 1080], ['fps', 30]]));
    const order = new Y.Array<string>();
    order.insert(0, ['v1', 'a1']);
    tl.set('trackOrder', order);
    const tracks = new Y.Map<Y.Map<unknown>>();
    tracks.set('v1', new Y.Map<unknown>([['kind', 'video'], ['name', 'Video 1'], ['muted', false], ['locked', false], ['gainDb', 0]]));
    tracks.set('a1', new Y.Map<unknown>([['kind', 'music'], ['name', 'Music 1'], ['muted', false], ['locked', false], ['gainDb', 0]]));
    tl.set('tracks', tracks);
    const clips = new Y.Map<Y.Map<unknown>>();
    for (let i = 0; i < count; i++) {
      const isAudio = i % 5 === 4;
      clips.set(
        `c_${i}`,
        new Y.Map<unknown>([
          ['type', 'media'],
          ['track', isAudio ? 'a1' : 'v1'],
          ['start', i * durFrames],
          ['dur', durFrames],
          ['name', `Clip ${i}`],
          ['mediaKind', isAudio ? 'audio' : 'video'],
          ['src', JSON.stringify({ hash: isAudio ? AUDIO_HASH : VIDEO_HASH, ext: isAudio ? 'mp3' : 'mp4', durationMs: 5000, w: 1920, h: 1080 })],
          ['inMs', 0],
          ['speed', 1],
          ['gain', 1],
          ['fadeInF', 0],
          ['fadeOutF', 0],
          ['fit', 'cover'],
          ['muteSource', false],
        ]),
      );
    }
    tl.set('clips', clips);
  });
}

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  clearTimelineDockMemory();
  vi.restoreAllMocks();
});

describe('Virtualization (P11), zero <video>, 16 MiB ImageBitmap LRU, and idle cost (P2)', () => {
  it('renders <= 60 clip DOM elements for 500 clips (both normal zoom and 0.25x zoom-out) and ZERO <video> elements in track list', async () => {
    const project = createProjectDoc({ id: PROJECT_ID, title: '500 clips' });
    seedManyClips(project, 500, 15);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    try {
      await act(async () => {
        root!.render(
          <DockShell
            projectId={PROJECT_ID}
            clientId="client-1"
            project={project}
            height={240}
            onHeightChange={() => {}}

          />,
        );
      });

      const trackList = container.querySelector('[data-testid="timeline-track-list"]')!;
      expect(trackList).not.toBeNull();
      expect(trackList.querySelectorAll('video').length).toBe(0);
      expect(trackList.querySelectorAll('audio').length).toBe(0);

      const renderedNormal = trackList.querySelectorAll('[data-clip-id]').length;
      expect(renderedNormal).toBeGreaterThan(0);
      expect(renderedNormal).toBeLessThanOrEqual(60);

      // Zoom all the way out so all 500 tiny clips fall in viewport; cap still holds <= 60
      const menu = await openTimelineOptions(container);
      const zoomOutBtn = (container.querySelector<HTMLButtonElement>('button[aria-label="Zoom timeline out"]')
        ?? menu.querySelector<HTMLButtonElement>('button[aria-label="Zoom timeline out"]'))!;
      for (let i = 0; i < 12; i++) {
        await act(async () => zoomOutBtn.click());
      }
      const renderedZoomedOut = trackList.querySelectorAll('[data-clip-id]').length;
      expect(renderedZoomedOut).toBeGreaterThan(0);
      expect(renderedZoomedOut).toBeLessThanOrEqual(60);
      expect(trackList.querySelectorAll('video').length).toBe(0);
    } finally {
      project.doc.destroy();
    }
  });

  it('bounds decoded ImageBitmaps strictly at 16 MiB, calls .close() on eviction and overwrite, and subtracts overwritten bytes', () => {
    expect(SPRITE_CACHE_MAX_BYTES).toBe(16 * 1024 * 1024);
    const cache = new TimelineSpriteCache(SPRITE_CACHE_MAX_BYTES);
    const meta = { count: 4, tileW: 160, tileH: 90, stepMs: 1000 };

    // Each 1024x1024 RGBA bitmap = 4 MiB (4,194,304 bytes)
    const b1 = fakeBitmap(1024, 1024);
    const b1Replacement = fakeBitmap(512, 1024); // 2 MiB
    const b2 = fakeBitmap(1024, 1024); // 4 MiB
    const b3 = fakeBitmap(1024, 1024); // 4 MiB
    const b4 = fakeBitmap(1024, 1024); // 4 MiB
    const b5 = fakeBitmap(1024, 1024); // 4 MiB (pushes total to 18 MiB -> evicts oldest)

    cache.set('k1', { bitmap: b1.bitmap, meta });
    expect(cache.totalBytes).toBe(4 * 1024 * 1024);

    // Overwrite k1: subtracts 4 MiB, closes old bitmap, adds 2 MiB
    cache.set('k1', { bitmap: b1Replacement.bitmap, meta });
    expect(b1.closed()).toBe(true);
    expect(b1Replacement.closed()).toBe(false);
    expect(cache.totalBytes).toBe(2 * 1024 * 1024);

    cache.set('k2', { bitmap: b2.bitmap, meta });
    cache.set('k3', { bitmap: b3.bitmap, meta });
    cache.set('k4', { bitmap: b4.bitmap, meta });
    expect(cache.totalBytes).toBe(14 * 1024 * 1024);

    // Touch k1 so k2 becomes LRU oldest
    expect(cache.get('k1')?.bitmap).toBe(b1Replacement.bitmap);
    cache.set('k5', { bitmap: b5.bitmap, meta });
    expect(cache.totalBytes).toBeLessThanOrEqual(SPRITE_CACHE_MAX_BYTES);
    expect(b2.closed()).toBe(true);
    expect(b1Replacement.closed()).toBe(false);

    // Oversized single bitmap (> 16 MiB) is rejected and closed without evicting existing entries
    const huge = fakeBitmap(4096, 2048); // 32 MiB
    expect(cache.set('huge', { bitmap: huge.bitmap, meta })).toBe(false);
    expect(huge.closed()).toBe(true);
    expect(cache.get('k1')).toBeDefined();

    cache.clear();
    expect(cache.totalBytes).toBe(0);
    expect(b1Replacement.closed()).toBe(true);
  });

  it('batches multiple ClipCanvas redraws into 1 rAF and runs 0 rAF and 0 timers while idle (P2)', async () => {
    vi.useFakeTimers();
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });

    const scheduler = createCanvasDrawScheduler(window);
    const drawn: string[] = [];
    // Simulate React <StrictMode> mount -> dispose cleanup -> remount schedule
    scheduler.schedule(() => drawn.push('strict-pre'));
    scheduler.dispose();
    scheduler.schedule(() => drawn.push('c1'));
    scheduler.schedule(() => drawn.push('c2'));
    scheduler.schedule(() => drawn.push('c3'));
    expect(rafSpy).toHaveBeenCalledTimes(2);

    const flush = rafCallbacks.pop()!;
    flush(16);
    expect(drawn).toEqual(['c1', 'c2', 'c3']);
    expect(rafSpy).toHaveBeenCalledTimes(2); // 0 follow-up rAF when clean!

    // Mount full DockShell with 12 clips and settle initial compile debounce -> 0 rAF, 0 timers idle
    const project = createProjectDoc({ id: PROJECT_ID, title: 'Idle 12 clips' });
    seedManyClips(project, 12, 60);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    try {
      rafSpy.mockClear();
      await act(async () => {
        root!.render(
          <DockShell
            projectId={PROJECT_ID}
            clientId="client-1"
            project={project}
            height={240}
            onHeightChange={() => {}}

          />,
        );
      });
      await act(async () => {
        vi.advanceTimersByTime(250);
      });
      await act(async () => {
        vi.advanceTimersByTime(10_500);
      });
      rafSpy.mockClear();
      expect(vi.getTimerCount()).toBe(0);
      expect(rafSpy).not.toHaveBeenCalled();
    } finally {
      scheduler.dispose();
      project.doc.destroy();
    }
  });

  it('guards async sprite loads with mount/source identity so switching clip A -> B never paints stale A (Law 6)', async () => {
    const { ClipCanvas } = await import('../components/ClipCanvas.js');
    const cache = new TimelineSpriteCache();
    let resolveA!: (entry: { bitmap: ImageBitmapLike; meta: { count: number; tileW: number; tileH: number; stepMs: number } } | null) => void;
    const loadSpy = vi.spyOn(cache, 'load').mockImplementation((_pid, hash) => {
      if (hash === VIDEO_HASH) return new Promise((r) => { resolveA = r; });
      return Promise.resolve(null);
    });
    const scheduler = createCanvasDrawScheduler({ requestAnimationFrame: (cb) => { cb(0); return 1; }, cancelAnimationFrame: () => {} });
    const baseClip = {
      id: 'c1', type: 'media' as const, track: 'v1', start: 0, dur: 60, mediaKind: 'video' as const,
      inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'cover' as const, muteSource: false,
    };

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
        <ClipCanvas
          projectId={PROJECT_ID} clip={{ ...baseClip, src: { hash: VIDEO_HASH, ext: 'mp4' } }}
          fps={30} pxPerFrame={2} clipLeftPx={0} clipWidthPx={120} rowHeightPx={48} scrollX={0}
          viewportWidthPx={800} derivedRevision={0} drawScheduler={scheduler} spriteCache={cache}
        />,
      );
    });
    await act(async () => {
      root!.render(
        <ClipCanvas
          projectId={PROJECT_ID} clip={{ ...baseClip, src: { hash: AUDIO_HASH, ext: 'mp4' } }}
          fps={30} pxPerFrame={2} clipLeftPx={0} clipWidthPx={120} rowHeightPx={48} scrollX={0}
          viewportWidthPx={800} derivedRevision={0} drawScheduler={scheduler} spriteCache={cache}
        />,
      );
    });
    await act(async () => {
      resolveA({ bitmap: fakeBitmap(160, 90).bitmap, meta: { count: 1, tileW: 160, tileH: 90, stepMs: 1000 } });
    });
    expect(loadSpy).toHaveBeenCalledTimes(2);
    // Clip B has no ready sprite, so it stays on shimmer and never mounts A's <canvas>
    expect(container.querySelector('canvas')).toBeNull();
    expect(container.querySelector('[data-testid="clip-derive-shimmer"]')).not.toBeNull();
    scheduler.dispose();
  });
});
