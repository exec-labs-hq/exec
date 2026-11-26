import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaClip } from 'exec-video/model';
import { ClipCanvas } from '../components/ClipCanvas.js';
import { TrackList } from '../components/TrackList.js';
import { createCanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import { TimelinePeaksCache } from '../runtime/sprite-cache.js';
import { usePlayhead, type PlayheadControl } from '../runtime/usePlayhead.js';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const PROJECT_ID = 'cp_6758e791-4cfd-4fb8-9ac6-866f567a666d';
const AUDIO_HASH = 'c'.repeat(64);

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount());
    root = null;
  }
  container?.remove();
  container = null;
  vi.restoreAllMocks();
});

describe('timeline horizontal scroll stability and flicker-free rendering', () => {
  it('detaches playhead auto-follow when the user scrolls horizontally during playback instead of snapping scrollLeft back', async () => {
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    let controls!: PlayheadControl;

    function Probe() {
      const scrollerRef = useRef<HTMLDivElement | null>(null);
      controls = usePlayhead({ fps: 30, durationF: 2288, pxPerFrame: 2, scrollerRef });
      return <div ref={scrollerRef}><div ref={controls.playheadRef} /></div>;
    }

    try {
      await act(async () => root!.render(<Probe />));
      const scroller = container.firstElementChild as HTMLDivElement;
      Object.defineProperties(scroller, {
        clientWidth: { value: 1258, configurable: true },
        scrollWidth: { value: 5708, configurable: true },
      });

      await act(async () => controls.play());
      await act(async () => vi.advanceTimersByTimeAsync(150));
      expect(scroller.scrollLeft).toBe(0);

      // User scrolls far right to inspect/trim a stretched 63.9s audio clip while playback is active.
      await act(async () => {
        scroller.scrollLeft = 4350;
        scroller.dispatchEvent(new Event('scroll'));
      });
      await act(async () => vi.advanceTimersByTimeAsync(600));
      expect(scroller.scrollLeft).toBe(4350);

      // Gradual scroll across a visible playhead also keeps user scroll without left-edge snapback.
      await act(async () => {
        controls.pause();
        controls.seek(150); // x = 300px
        scroller.scrollLeft = 0;
        controls.play();
      });
      await act(async () => vi.advanceTimersByTimeAsync(50));
      await act(async () => {
        scroller.scrollLeft = 120;
        scroller.dispatchEvent(new Event('scroll'));
      });
      await act(async () => vi.advanceTimersByTimeAsync(50));
      await act(async () => {
        scroller.scrollLeft = 480; // playhead (x ~ 306px) is now off the left edge
        scroller.dispatchEvent(new Event('scroll'));
      });
      await act(async () => vi.advanceTimersByTimeAsync(400));
      expect(scroller.scrollLeft).toBe(480);

      // Explicit restart of Play re-arms auto-follow and reveals an offscreen playhead.
      await act(async () => {
        controls.pause();
        controls.play();
      });
      expect(scroller.scrollLeft).toBeLessThan(480);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps long audio clip canvas tiles stable across intra-window scrolls and repaints synchronously on tile step', async () => {
    const fillRectCalls: number[] = [];
    const fakeCtx = {
      clearRect: vi.fn(),
      fillRect: vi.fn((x: number) => { fillRectCalls.push(x); }),
      drawImage: vi.fn(),
      fillStyle: '',
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() => fakeCtx) as unknown as typeof HTMLCanvasElement.prototype.getContext,
    );

    const peaksCache = new TimelinePeaksCache();
    peaksCache.set(`${PROJECT_ID}:${AUDIO_HASH}`, new Uint8Array(3200).fill(180));
    const deferredCallbacks: FrameRequestCallback[] = [];
    const scheduler = createCanvasDrawScheduler({
      requestAnimationFrame: (cb) => { deferredCallbacks.push(cb); return deferredCallbacks.length; },
      cancelAnimationFrame: () => {},
    });

    const longClip: MediaClip = {
      id: '8H_J2t6WGhdT', type: 'media', mediaKind: 'audio', track: 't_voice', start: 363, dur: 1918,
      src: { hash: AUDIO_HASH, ext: 'mp3', durationMs: 63_933 },
      inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'cover', muteSource: false,
    };

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    const renderAt = async (scrollX: number) => {
      await act(async () => {
        root!.render(
          <ClipCanvas
            projectId={PROJECT_ID} clip={longClip} fps={30} pxPerFrame={2}
            clipLeftPx={726} clipWidthPx={3836} rowHeightPx={48} scrollX={scrollX}
            viewportWidthPx={1138} derivedRevision={0} drawScheduler={scheduler} peaksCache={peaksCache}
          />,
        );
      });
    };

    await renderAt(1000);
    // Cold mount schedules via drawScheduler so bulk mounts stay frame-budgeted.
    while (deferredCallbacks.length > 0) deferredCallbacks.shift()!(16);
    const canvas = container.querySelector('canvas')!;
    expect(canvas).not.toBeNull();
    const initialLeft = canvas.style.left;
    const initialWidth = canvas.style.width;
    expect(fillRectCalls.length).toBeGreaterThan(0);

    // Scrolling within the same 256px tile must NOT shift canvas.style.left or resize/clear the canvas.
    fillRectCalls.length = 0;
    fakeCtx.clearRect.mockClear();
    await renderAt(1024);
    await renderAt(1060);
    expect(canvas.style.left).toBe(initialLeft);
    expect(canvas.style.width).toBe(initialWidth);
    expect(fakeCtx.clearRect).not.toHaveBeenCalled();

    // Stepping into a new tile repaints synchronously in the same commit without waiting for deferred rAF.
    await renderAt(1400);
    expect(canvas.style.left).not.toBe(initialLeft);
    expect(fillRectCalls.length).toBeGreaterThan(0);
    scheduler.dispose();
  });

  it('contains overscroll on TrackList and clamps Shift+Wheel horizontal scrolling cleanly', async () => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const playheadRef = { current: null };
    const scheduler = createCanvasDrawScheduler();

    await act(async () => {
      root!.render(
        <TrackList
          projectId={PROJECT_ID} tracks={[]} clipsByTrack={new Map()} fps={30} durationF={900}
          pxPerFrame={2} contentWidthPx={2400} scrollX={0} trackHeights={{}}
          visibleRange={{ startFrame: 0, endFrame: 300 }} derivedRevision={0} drawScheduler={scheduler}
          selection={new Set()} dragPreview={null} snapGuide={null} playheadRef={playheadRef}
          onScrollChange={() => {}} onViewportMeasure={() => {}} onZoomStep={() => {}}
          onSeek={() => {}} onScrubChange={() => {}} onSelectClip={() => {}} onClearSelection={() => {}}
          onMoveStart={() => {}} onTrimStart={() => {}} onAddTransition={() => {}}
          onToggleMute={() => {}} onToggleLock={() => {}} onGainCommit={() => {}}
        />,
      );
    });

    const trackList = container.querySelector<HTMLDivElement>('[data-testid="timeline-track-list"]')!;
    expect(trackList.classList.contains('overscroll-contain')).toBe(true);
    Object.defineProperties(trackList, {
      clientWidth: { value: 1000, configurable: true },
      scrollWidth: { value: 2400, configurable: true },
    });
    const wheelEv = Object.assign(new WheelEvent('wheel', { deltaY: 5000, deltaX: 0, bubbles: true, cancelable: true }), { shiftKey: true });
    await act(async () => { trackList.dispatchEvent(wheelEv); });
    expect(wheelEv.defaultPrevented).toBe(true);
    expect(trackList.scrollLeft).toBe(1400);
    scheduler.dispose();
  });
});
