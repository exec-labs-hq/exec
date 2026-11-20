import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createProjectDoc } from '@exec-studio/sync';
import { ClipCanvas } from '../components/ClipCanvas.js';
import DockShell from '../components/DockShell.js';
import { createCanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import {
  TimelinePeaksCache,
  TimelineSpriteCache,
  type ImageBitmapLike,
} from '../runtime/sprite-cache.js';

const native = vi.hoisted(() => ({
  lease: vi.fn(async () => ({ token: 'd'.repeat(64), expiresInMs: 60_000 })),
  deriveStatus: vi.fn(async () => ({})),
}));

vi.mock('../../../../platform/tauri/studio/media.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/media.js')>()),
  studioMediaLease: native.lease,
  studioMediaDeriveStatus: native.deriveStatus,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROJECT_ID = 'cp_11111111-1111-1111-1111-111111111111';
const HASH_A = '1'.repeat(40);
const HASH_B = '2'.repeat(40);

let root: Root | undefined;
let container: HTMLDivElement | undefined;

function makeFakeBitmap(width: number, height: number): { bitmap: ImageBitmapLike & { width: number; height: number }; isClosed: () => boolean } {
  let closed = false;
  return {
    isClosed: () => closed,
    bitmap: {
      get width() { return closed ? 0 : width; },
      get height() { return closed ? 0 : height; },
      close() { closed = true; },
    },
  };
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  vi.restoreAllMocks();
});

describe('Evicted ImageBitmap guard, clear() async race, and non-1x shuttle sync', () => {
  it('skips drawImage/clearRect on an evicted closed ImageBitmap and reloads fresh sprite without throwing', async () => {
    const cache = new TimelineSpriteCache(1024 * 1024); // 1 MiB cap
    const meta = { count: 1, tileW: 256, tileH: 256, stepMs: 1000 };
    const bmpA = makeFakeBitmap(512, 256); // 512 KiB
    const bmpB = makeFakeBitmap(512, 384); // 768 KiB -> evicts bmpA!
    const bmpReloaded = makeFakeBitmap(256, 256);

    cache.set(`${PROJECT_ID}:video:${HASH_A}`, { bitmap: bmpA.bitmap, meta });
    const loadSpy = vi.spyOn(cache, 'load').mockImplementation(async () => {
      cache.set(`${PROJECT_ID}:video:${HASH_A}`, { bitmap: bmpReloaded.bitmap, meta });
      return cache.get(`${PROJECT_ID}:video:${HASH_A}`) ?? null;
    });

    const clearRectCalls: number[] = [];
    const drawImageCalls: unknown[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
      clearRect: () => { clearRectCalls.push(1); },
      drawImage: (img: ImageBitmapLike) => {
        if (img === bmpA.bitmap && bmpA.isClosed()) {
          throw new DOMException('The image source is detached/closed', 'InvalidStateError');
        }
        drawImageCalls.push(img);
      },
      fillRect: () => {},
      fillStyle: '',
    })) as never);

    const scheduler = createCanvasDrawScheduler({
      requestAnimationFrame: (cb) => { cb(16); return 1; },
      cancelAnimationFrame: () => {},
    });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    const clip = {
      id: 'c1', type: 'media' as const, track: 'v1', start: 0, dur: 60, mediaKind: 'video' as const,
      src: { hash: HASH_A, ext: 'mp4' }, inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'cover' as const, muteSource: false,
    };

    await act(async () => {
      root!.render(
        <ClipCanvas
          projectId={PROJECT_ID} clip={clip} fps={30} pxPerFrame={2} clipLeftPx={0} clipWidthPx={120}
          rowHeightPx={48} scrollX={0} viewportWidthPx={800} derivedRevision={0} drawScheduler={scheduler} spriteCache={cache}
        />,
      );
    });
    expect(drawImageCalls.length).toBeGreaterThan(0);

    // Evict HASH_A while ClipCanvas holds its entry in state, then scroll to trigger paint()
    cache.set(`${PROJECT_ID}:video:${HASH_B}`, { bitmap: bmpB.bitmap, meta });
    expect(bmpA.isClosed()).toBe(true);
    clearRectCalls.length = 0;
    drawImageCalls.length = 0;

    await act(async () => {
      root!.render(
        <ClipCanvas
          projectId={PROJECT_ID} clip={clip} fps={30} pxPerFrame={2} clipLeftPx={0} clipWidthPx={120}
          rowHeightPx={48} scrollX={96} viewportWidthPx={800} derivedRevision={0} drawScheduler={scheduler} spriteCache={cache}
        />,
      );
    });

    // Closed bitmap never cleared or threw; reload fetched fresh bitmap and drew it cleanly
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(drawImageCalls).toContain(bmpReloaded.bitmap);
    scheduler.dispose();
  });

  it('discards and closes in-flight sprite and peaks loads that resolve after clear()', async () => {
    const spriteCache = new TimelineSpriteCache();
    const peaksCache = new TimelinePeaksCache();
    const decoded = makeFakeBitmap(160, 90);
    let finishFetch!: () => void;

    const origBitmap = globalThis.createImageBitmap;
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = vi.fn(async () => decoded.bitmap);

    try {
      let resolveImgReady!: () => void;
      const imgRequested = new Promise<void>((r) => { resolveImgReady = r; });
      const slowFetch = vi.fn(
        (url: string | URL | Request) =>
          new Promise<Response>((resolve) => {
            const target = String(url);
            if (target.endsWith('.json')) {
              resolve(new Response(JSON.stringify({ count: 1, tileW: 160, tileH: 90, stepMs: 1000 }), { status: 200 }));
              return;
            }
            resolveImgReady();
            finishFetch = () => resolve(new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }));
          }),
      );

      const spritePromise = spriteCache.load(PROJECT_ID, HASH_A, 'video', slowFetch as unknown as typeof fetch);
      await imgRequested;
      spriteCache.clear();
      finishFetch();
      const spriteRes = await spritePromise;

      expect(spriteRes).toBeNull();
      expect(decoded.isClosed()).toBe(true);
      expect(spriteCache.totalBytes).toBe(0);

      let finishPeaks!: () => void;
      const peaksPromise = peaksCache.load(
        PROJECT_ID,
        HASH_A,
        (() => new Promise<Response>((r) => { finishPeaks = () => r(new Response(new Uint8Array([9, 8, 7]), { status: 200 })); })) as unknown as typeof fetch,
      );
      peaksCache.clear();
      finishPeaks();
      expect(await peaksPromise).toBeNull();
      expect(peaksCache.get(`${PROJECT_ID}:${HASH_A}`)).toBeUndefined();
    } finally {
      (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = origBitmap;
    }
  });

  it('keeps PlayerSurface paused during reverse (J) or 2x (L+L) shuttle so preview seeks instead of playing forward 1x', async () => {
    const project = createProjectDoc({ id: PROJECT_ID, title: 'Shuttle' });
    project.doc.transact(() => {
      const tl = project.doc.getMap('timeline');
      tl.set('settings', new Y.Map<unknown>([['width', 1920], ['height', 1080], ['fps', 30]]));
      const order = new Y.Array<string>();
      order.insert(0, ['v1']);
      tl.set('trackOrder', order);
      const tracks = new Y.Map<Y.Map<unknown>>();
      tracks.set('v1', new Y.Map<unknown>([['kind', 'video'], ['name', 'V1'], ['muted', false], ['locked', false], ['gainDb', 0]]));
      tl.set('tracks', tracks);
      const clips = new Y.Map<Y.Map<unknown>>();
      clips.set('c1', new Y.Map<unknown>([
        ['type', 'media'], ['track', 'v1'], ['start', 0], ['dur', 120],
        ['mediaKind', 'video'], ['src', JSON.stringify({ hash: HASH_A, ext: 'mp4', durationMs: 5000 })],
      ]));
      tl.set('clips', clips);
    });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    try {
      await act(async () => {
        root!.render(
          <DockShell projectId={PROJECT_ID} clientId="c1" project={project} height={240} onHeightChange={() => {}} onClose={() => {}} />,
        );
      });

      const playerEl = container.querySelector('hyperframes-player') as HTMLElement & {
        play?: () => void;
        pause?: () => void;
        seek?: (s: number) => void;
      };
      const playSpy = vi.fn();
      const pauseSpy = vi.fn();
      playerEl.play = playSpy;
      playerEl.pause = pauseSpy;
      playerEl.seek = vi.fn();

      const dock = container.querySelector<HTMLElement>('[data-testid="timeline-dock"]')!;
      dock.focus();

      // Press L once -> 1x forward -> PlayerSurface calls play()
      await act(async () => {
        dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }));
      });
      expect(playSpy).toHaveBeenCalledTimes(1);

      // Press L again -> 2x shuttle -> PlayerSurface pauses 1x native playback so readout seeks drive it!
      await act(async () => {
        dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }));
      });
      expect(pauseSpy).toHaveBeenCalledTimes(1);

      // Press J -> -1x reverse shuttle -> play() is NOT called again!
      playSpy.mockClear();
      await act(async () => {
        dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true }));
      });
      expect(playSpy).not.toHaveBeenCalled();

      await act(async () => {
        dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true, cancelable: true }));
      });
    } finally {
      project.doc.destroy();
    }
  });
});
