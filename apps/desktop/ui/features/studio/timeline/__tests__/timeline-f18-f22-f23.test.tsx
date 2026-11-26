import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as VideoBlocks from 'exec-video/blocks';
import type { CaptionClip, MediaClip, MotionClip } from 'exec-video/model';

const mocks = vi.hoisted(() => ({
  previewUrl: vi.fn((id: string) => (id === 'retired-block' ? '' : `/blocks/${id}.png`)),
}));

vi.mock('exec-video/blocks', async (importOriginal) => {
  const actual = await importOriginal<typeof VideoBlocks>();
  return { ...actual, getBlockPreviewUrl: (id: string) => mocks.previewUrl(id) };
});

import { BlockGallery } from '../components/BlockGallery.js';
import { CaptionWordTable } from '../components/CaptionWordTable.js';
import { ClipLayer } from '../components/ClipLayer.js';
import { MotionInspector } from '../components/MotionInspector.js';
import { TrackList } from '../components/TrackList.js';
import { clearTimelineDockMemory, recallTimelineState, rememberTimelineState } from '../model/timeline-state.js';
import { createCanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import { cancelPendingInspectorEdits, flushPendingInspectorEdits } from '../runtime/pending-inspector-edits.js';
import { TimelineSpriteCache } from '../runtime/sprite-cache.js';
import { useAudioPreview, type AudioPreview } from '../runtime/useAudioPreview.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P_A = 'cp_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

let root: Root | undefined;
let host: HTMLDivElement | undefined;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = host = undefined;
  clearTimelineDockMemory();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Timeline F18.2, F18.3, F21.2, F22.2, F22.3, and F23.7 regressions', () => {
  it('F18.2 & F21.2: renders cross-track drag ghost on target track and hides transition seams when clips < 28px', async () => {
    const scheduler = createCanvasDrawScheduler();
    const c1: MediaClip = {
      id: 'c_1', type: 'media', mediaKind: 'video', track: 't_v1', start: 0, dur: 10,
      src: null, inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'cover', muteSource: true,
    };
    const c2: MediaClip = { ...c1, id: 'c_2', start: 10, dur: 10 };
    const drag = { clipId: 'c_1', start: 15, dur: 10, trackId: 't_v2' };

    await act(async () => root!.render(
      <div>
        <div data-testid="origin">
          <ClipLayer projectId={P_A} trackId="t_v1" trackKind="video" locked={false} visibleClips={[c1, c2]} allTrackClips={[c1, c2]}
            fps={30} pxPerFrame={2} contentWidthPx={400} rowHeightPx={48} scrollX={0} viewportWidthPx={400}
            derivedRevision={0} drawScheduler={scheduler} selection={new Set(['c_1'])} dragPreview={drag} draggedClip={c1}
            onSelectClip={() => {}} onMoveStart={() => {}} onTrimStart={() => {}} onAddTransition={() => {}} />
        </div>
        <div data-testid="target">
          <ClipLayer projectId={P_A} trackId="t_v2" trackKind="video" locked={false} visibleClips={[]} allTrackClips={[]}
            fps={30} pxPerFrame={2} contentWidthPx={400} rowHeightPx={48} scrollX={0} viewportWidthPx={400}
            derivedRevision={0} drawScheduler={scheduler} selection={new Set(['c_1'])} dragPreview={drag} draggedClip={c1}
            onSelectClip={() => {}} onMoveStart={() => {}} onTrimStart={() => {}} onAddTransition={() => {}} />
        </div>
      </div>,
    ));
    expect(host!.querySelector('[data-testid="origin"] [data-clip-id="c_1"]')).toBeNull();
    expect(host!.querySelector('[data-testid="target"] [data-clip-id="c_1"]')).not.toBeNull();
    expect(host!.querySelector('[data-transition-clip-id="c_2"]')).toBeNull();
    scheduler.dispose();
  });

  it('F18.3: remembers scroll/scene/playhead, restores TrackList scroll, and flushes or cancels inspector edits cleanly', async () => {
    rememberTimelineState(P_A, { scrollX: 140, scrollY: 64, playheadFrame: 42, sceneClipId: 'm_1', sceneFrame: 12 });
    expect(recallTimelineState(P_A)).toMatchObject({ scrollX: 140, scrollY: 64, playheadFrame: 42, sceneClipId: 'm_1', sceneFrame: 12 });

    const scheduler = createCanvasDrawScheduler();
    await act(async () => root!.render(
      <TrackList projectId={P_A} tracks={[]} clipsByTrack={new Map()} fps={30} durationF={90} pxPerFrame={2} contentWidthPx={500}
        scrollX={140} initialScrollY={64} trackHeights={{}} visibleRange={{ startFrame: 0, endFrame: 90 }} derivedRevision={0} drawScheduler={scheduler}
        selection={new Set()} dragPreview={null} snapGuide={null} playheadRef={{ current: null }}
        onScrollChange={() => {}} onViewportMeasure={() => {}} onZoomStep={() => {}} onSeek={() => {}} onScrubChange={() => {}}
        onSelectClip={() => {}} onClearSelection={() => {}} onMoveStart={() => {}} onTrimStart={() => {}} onAddTransition={() => {}}
        onToggleMute={() => {}} onToggleLock={() => {}} onGainCommit={() => {}} />,
    ));
    const grid = host!.querySelector<HTMLDivElement>('[data-testid="timeline-track-list"]')!;
    expect(grid.scrollLeft).toBe(140);
    expect(grid.scrollTop).toBe(64);
    scheduler.dispose();

    vi.useFakeTimers();
    const ops = vi.fn();
    const mClip: MotionClip = {
      id: 'm_1', type: 'motion', track: 't_m', start: 0, dur: 60, blockId: 'title-kinetic',
      source: { hash: '2'.repeat(40), ext: 'html' }, revision: 1, params: { text: 'Old' },
      paramDefs: [{ key: 'text', type: 'text', label: 'Headline', default: 'Old' }], assets: {}, scope: 'full',
    };
    const capClip: CaptionClip = {
      id: 'cap_1', type: 'caption', track: 't_c', start: 0, dur: 60, style: 'pop', position: 'bottom', scale: 1, colorToken: 'text-primary',
      words: [{ ms: 0, dur: 300, text: 'Alpha' }],
    };
    await act(async () => root!.render(
      <div>
        <MotionInspector clip={mClip} onDispatchOps={ops} />
        <CaptionWordTable clip={capClip} onDispatchOps={ops} />
      </div>,
    ));
    const mInput = host!.querySelector<HTMLInputElement>('[data-param-input="text"]')!;
    const wInput = host!.querySelector<HTMLInputElement>('input[aria-label="Word 1 text"]')!;
    const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setVal.call(mInput, 'Draft Title'); mInput.dispatchEvent(new Event('input', { bubbles: true }));
      setVal.call(wInput, 'Beta'); wInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(ops).not.toHaveBeenCalled();
    await act(async () => flushPendingInspectorEdits());
    expect(ops).toHaveBeenCalledTimes(2);

    ops.mockClear();
    await act(async () => { setVal.call(mInput, 'Discarded'); mInput.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => cancelPendingInspectorEdits());
    await act(async () => root!.unmount());
    root = undefined;
    expect(ops).not.toHaveBeenCalled();
  });

  it('F22.2, F22.3, F23.7: guards empty BlockGallery previewUrl, same-bitmap SpriteCache.set, and readyState===0 AudioPreview seek', async () => {
    mocks.previewUrl.mockReturnValue('');
    await act(async () => root!.render(
      <BlockGallery timeline={{ settings: { width: 1920, height: 1080, fps: 30 }, tracks: [], clips: [] }} playheadFrame={0} onDispatchOps={() => {}} />,
    ));
    expect(host!.querySelectorAll('img')).toHaveLength(0);

    const closeSpy = vi.fn();
    const bmp = { width: 10, height: 10, close: closeSpy };
    const cache = new TimelineSpriteCache(4096);
    const meta = { count: 1, tileW: 10, tileH: 10, stepMs: 1000 };
    expect(cache.set('k', { bitmap: bmp, meta })).toBe(true);
    expect(cache.totalBytes).toBe(400);
    expect(cache.set('k', { bitmap: bmp, meta: { ...meta, stepMs: 500 } })).toBe(true);
    expect(closeSpy).not.toHaveBeenCalled();
    expect(cache.totalBytes).toBe(400);

    let previewApi!: AudioPreview;
    function AudHarness() { previewApi = useAudioPreview(P_A, true); return null; }
    await act(async () => root!.render(<AudHarness />));
    let createdAudio: HTMLAudioElement | null = null;
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = origCreate(tag);
      if (tag === 'audio') {
        const audio = el as HTMLAudioElement;
        audio.play = vi.fn(async () => {});
        Object.defineProperty(audio, 'readyState', { value: 0, configurable: true });
        Object.defineProperty(audio, 'src', {
          configurable: true,
          get: () => audio.getAttribute('src') ?? '',
          set: (v: string) => { audio.setAttribute('src', v); audio.currentTime = 0; },
        });
        createdAudio = audio;
      }
      return el;
    }) as typeof document.createElement);

    const expiresAt = Date.now() + 10_000;
    const item = { id: 'a1', label: 'Song', source: () => ({ url: 'exec-studio://p/a.mp3', expiresAt }) };
    await act(async () => { await previewApi.toggle(item, document); });
    createdAudio!.currentTime = 4.25;
    await act(async () => { await previewApi.toggle(item, document); });
    vi.spyOn(Date, 'now').mockReturnValue(expiresAt + 1);
    await act(async () => { await previewApi.toggle(item, document); });
    expect(createdAudio!.currentTime).toBe(0);
    await act(async () => { createdAudio!.dispatchEvent(new Event('loadedmetadata')); });
    expect(createdAudio!.currentTime).toBeCloseTo(4.25);
  });
});
