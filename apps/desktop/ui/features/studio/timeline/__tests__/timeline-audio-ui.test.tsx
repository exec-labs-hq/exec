import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createProjectDoc } from '@exec-studio/sync';
import type { MediaClip } from 'exec-video/model';
import { CanvasGenerateModelPill } from '../../composer/components/CanvasGenerateModelPill.js';
import { subscribeTimelineAudioTarget, type TimelineAudioTarget } from '../../composer/model/audio-target.js';
import { ClipCanvas } from '../components/ClipCanvas.js';
import DockShell from '../components/DockShell.js';
import { clearTimelineDockMemory } from '../model/timeline-state.js';
import { createCanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import { TimelinePeaksCache } from '../runtime/sprite-cache.js';

const native = vi.hoisted(() => ({
  lease: vi.fn(async () => ({ token: 'e'.repeat(64), expiresInMs: 60_000 })),
  deriveStatus: vi.fn(async () => ({})),
  timelineEdit: vi.fn(async (_args?: unknown) => ({ applied: 1, created: [], changed: [], durationF: 90, warnings: [] })),
  generateAudio: vi.fn(async (_args?: unknown) => ({ generationId: 'gen_aud_1', placeholders: ['14:1'], clip: 'clip_pend_1' })),
  transcribe: vi.fn(async (_args?: unknown) => ({ generationId: 'gen_tx_1' })),
}));

vi.mock('../../../../platform/tauri/studio/media.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/media.js')>()),
  studioMediaLease: native.lease,
  studioMediaDeriveStatus: native.deriveStatus,
}));

vi.mock('../../../../platform/tauri/studio/timeline.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/timeline.js')>()),
  studioTimelineEdit: native.timelineEdit,
}));

vi.mock('../../../../platform/tauri/studio/generation.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/generation.js')>()),
  studioGenerateAudio: native.generateAudio,
  studioMediaTranscribe: native.transcribe,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROJECT_ID = 'cp_11111111-1111-1111-1111-111111111111';
const CLIENT_ID = 'client_1';
const AUD_HASH = 'a'.repeat(40);
const AUD_HASH_2 = 'b'.repeat(40);

let root: Root | undefined;
let container: HTMLDivElement | undefined;

function renderNode(node: React.ReactNode): Promise<void> {
  if (!container) {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  }
  return act(async () => {
    root!.render(node);
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  clearTimelineDockMemory();
  vi.clearAllMocks();
});

describe('SL11 timeline waveform rows, track header audio controls, + menu, and Captions context menu', () => {
  it('draws peaks-v1 only for visible audio clips, skips off-viewport clips, uses <= 1 <audio>, and 0 decodeAudioData', async () => {
    const decodeSpy = vi.fn();
    (globalThis as unknown as { AudioContext?: unknown }).AudioContext = class {
      decodeAudioData = decodeSpy;
    };
    const fillRectSpy = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() => ({
        clearRect: vi.fn(),
        fillRect: fillRectSpy,
        fillStyle: '',
      })) as never,
    );
    const peaksCache = new TimelinePeaksCache();
    peaksCache.set(`${PROJECT_ID}:${AUD_HASH}`, new Uint8Array([50, 160, 220, 80, 140, 255]));
    const loadPeaks = vi.spyOn(peaksCache, 'load').mockResolvedValue(new Uint8Array([40, 120, 200]));
    const scheduler = createCanvasDrawScheduler();
    const visibleClip: MediaClip = {
      id: 'c_vis', type: 'media', mediaKind: 'audio', track: 'm1', start: 0, dur: 90,
      src: { hash: AUD_HASH, ext: 'mp3', durationMs: 3000 },
      inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'cover', muteSource: false,
    };
    const offscreenClip: MediaClip = {
      ...visibleClip, id: 'c_off', start: 900, src: { hash: AUD_HASH_2, ext: 'mp3', durationMs: 3000 },
    };

    await renderNode(
      <div>
        <ClipCanvas
          projectId={PROJECT_ID} clip={visibleClip} fps={30} pxPerFrame={2}
          clipLeftPx={0} clipWidthPx={180} rowHeightPx={44} scrollX={0} viewportWidthPx={300}
          derivedRevision={0} drawScheduler={scheduler} peaksCache={peaksCache}
        />
        <ClipCanvas
          projectId={PROJECT_ID} clip={offscreenClip} fps={30} pxPerFrame={2}
          clipLeftPx={1800} clipWidthPx={180} rowHeightPx={44} scrollX={0} viewportWidthPx={300}
          derivedRevision={0} drawScheduler={scheduler} peaksCache={peaksCache}
        />
      </div>,
    );
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });

    expect(container!.querySelectorAll('canvas').length).toBe(1);
    expect(fillRectSpy).toHaveBeenCalled();
    expect(loadPeaks).not.toHaveBeenCalled();
    expect(document.querySelectorAll('audio').length).toBeLessThanOrEqual(1);
    expect(decodeSpy).not.toHaveBeenCalled();
    scheduler.dispose();
  });

  it('shows empty-timeline quick actions, duck toggle, track + menu -> composer Audio place, pending->filled clip, and Captions menu', async () => {
    const project = createProjectDoc({ id: PROJECT_ID, title: 'Audio Cut' });
    project.media.set(
      AUD_HASH,
      new Y.Map<unknown>([
        ['kind', 'audio'], ['hash', AUD_HASH], ['ext', 'mp3'], ['mime', 'audio/mpeg'],
        ['bytes', 24_000], ['width', 0], ['height', 0], ['source', 'generated'], ['durationMs', 4000],
      ]),
    );
    const onImportMedia = vi.fn();
    const onFocusPrompt = vi.fn();
    const onModeChange = vi.fn();
    const mockCatalog = (ref: string, name: string, maker: string) => ({
      updatedAt: '2026-11-20T00:00:00Z', defaultRef: ref,
      models: [{ ref, name, maker, featured: true, rank: 1, blurb: '', modes: ['create'], maxRefs: 0, params: {}, priceByResolution: {}, priceEstimate: 'estimated' as const }],
    });

    function Harness() {
      const [pillOpen, setPillOpen] = useState(false);
      const [dockMode, setDockMode] = useState<'dock' | 'expanded'>('expanded');
      const [audioTarget, setAudioTarget] = useState<TimelineAudioTarget | null>(null);
      useState(() => subscribeTimelineAudioTarget(PROJECT_ID, (t) => setAudioTarget(t)));
      return (
        <div>
          <CanvasGenerateModelPill
            audioEnabled
            context={{ open: pillOpen, onOpenChange: setPillOpen, compact: false }}
            state={{ catalog: { status: 'ready', catalog: { defaultRef: 'img:1', models: [] } }, choice: { ref: 'img:1' }, saved: { model: null, params: {} }, choose: vi.fn(), persist: vi.fn(async () => true) } as never}
            mediaState={{
              audioCatalogs: {
                music: mockCatalog('openrouter:google/lyria-3-clip-preview', 'Lyria Clip', 'google'),
                voice: mockCatalog('openrouter:openai/gpt-audio-mini', 'GPT Audio Mini', 'openai'),
                sfx: null,
              },
              selectedAudioModels: { music: null, voice: null, sfx: null },
              savedAudio: { music: { model: null, params: {} }, voice: { model: null, params: {} }, sfx: { model: null, params: {} } },
              imageChips: {}, audioChips: { music: {}, voice: {}, sfx: {} },
              audioTarget, clearAudioTarget: () => setAudioTarget(null),
              enableAudioCatalogs: vi.fn(), setImageChip: vi.fn(), pickAudioModel: vi.fn(), setAudioChip: vi.fn(),
              setAudioDefault: vi.fn(async () => true),
              generateAudio: async (request) => { await native.generateAudio({ project_id: PROJECT_ID, client_id: CLIENT_ID, request }); return true; },
            }}
          />
          <DockShell
            projectId={PROJECT_ID} clientId={CLIENT_ID} project={project} mode={dockMode}
            onModeChange={(m) => { setDockMode(m); onModeChange(m); }} onFocusPrompt={onFocusPrompt}
            height={260} onHeightChange={vi.fn()} onImportMedia={onImportMedia}
          />
        </div>
      );
    }

    await renderNode(<Harness />);

    // 1. Empty timeline quick actions
    expect(container!.querySelector('button[aria-label="Add media"]')).not.toBeNull();
    expect(container!.querySelector('button[aria-label="Generate music"]')).not.toBeNull();
    expect(container!.querySelector('button[aria-label="Generate voice"]')).not.toBeNull();
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('button[aria-label="Add media"]')!.click();
    });
    expect(onImportMedia).toHaveBeenCalledTimes(1);

    // 2. Seed music + voice tracks and a voice clip
    await act(async () => {
      project.doc.transact(() => {
        const tl = project.doc.getMap('timeline');
        tl.set('settings', new Y.Map<unknown>([['width', 1920], ['height', 1080], ['fps', 30]]));
        const order = new Y.Array<string>();
        order.insert(0, ['m1', 'vo1']);
        tl.set('trackOrder', order);
        const tracks = new Y.Map<Y.Map<unknown>>();
        tracks.set('m1', new Y.Map<unknown>([['kind', 'music'], ['name', 'Music'], ['muted', false], ['locked', false], ['gainDb', -14]]));
        tracks.set('vo1', new Y.Map<unknown>([['kind', 'voice'], ['name', 'Voice'], ['muted', false], ['locked', false], ['gainDb', 0]]));
        tl.set('tracks', tracks);
        const clips = new Y.Map<Y.Map<unknown>>();
        clips.set('c_vo', new Y.Map<unknown>([
          ['type', 'media'], ['track', 'vo1'], ['start', 0], ['dur', 90], ['name', 'Narration'],
          ['mediaKind', 'audio'], ['src', JSON.stringify({ hash: AUD_HASH, ext: 'mp3', durationMs: 3000 })],
          ['inMs', 0], ['speed', 1], ['gain', 1], ['fadeInF', 0], ['fadeOutF', 0], ['fit', 'cover'], ['muteSource', false],
        ]));
        tl.set('clips', clips);
      });
    });

    // 3. Duck toggle on music track header
    await act(async () => container!.querySelector<HTMLButtonElement>('button[aria-label="Music track"]')!.click());
    const duckBtn = document.querySelector<HTMLButtonElement>('[role="menu"][aria-label="Music track"] button[aria-label="Duck music under voice"]')!;
    expect(duckBtn).not.toBeNull();
    await act(async () => duckBtn.click());
    expect(native.timelineEdit).toHaveBeenCalledWith({
      project_id: PROJECT_ID,
      client_id: CLIENT_ID,
      ops: [{ op: 'track_set', id: 'm1', duck: true, duckDb: -12 }],
    });

    // 4. Track header + button -> Generate music -> opens Audio composer targeting m1 at playhead 0
    // The panel stays open after a toggle; the audio actions sit below the toggles.
    const genMusicItem = document.querySelector<HTMLButtonElement>('[role="menuitem"][data-audio-action="music"]')!;
    expect(genMusicItem).not.toBeNull();
    await act(async () => genMusicItem.click());
    expect(onModeChange).toHaveBeenCalledWith('dock');
    expect(onFocusPrompt).toHaveBeenCalledTimes(1);

    const textarea = container!.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(textarea).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(textarea, 'Warm minimal acoustic guitar, 90 BPM, instrumental');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      textarea.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('button[aria-label="Generate music"]')!.click();
    });
    expect(native.generateAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          kind: 'music',
          place: { track: 'm1', start: 0 },
        }),
      }),
    );

    // Simulate Host placing pending clip then filling on completion
    await act(async () => {
      project.doc.transact(() => {
        const clips = project.doc.getMap('timeline').get('clips') as Y.Map<Y.Map<unknown>>;
        clips.set('clip_pend_1', new Y.Map<unknown>([
          ['type', 'media'], ['track', 'm1'], ['start', 0], ['dur', 120], ['name', 'Music'],
          ['mediaKind', 'audio'], ['pending', 'gen_aud_1'],
          ['inMs', 0], ['speed', 1], ['gain', 1], ['fadeInF', 0], ['fadeOutF', 0], ['fit', 'cover'], ['muteSource', false],
        ]));
      });
    });
    expect(container!.querySelector('[data-clip-id="clip_pend_1"]')?.getAttribute('data-clip-state')).toBe('pending');

    await act(async () => {
      project.doc.transact(() => {
        const clips = project.doc.getMap('timeline').get('clips') as Y.Map<Y.Map<unknown>>;
        const pendingClip = clips.get('clip_pend_1')!;
        pendingClip.delete('pending');
        pendingClip.set('src', JSON.stringify({ hash: AUD_HASH, ext: 'mp3', durationMs: 4000 }));
      });
    });
    expect(container!.querySelector('[data-clip-id="clip_pend_1"]')?.getAttribute('data-clip-state')).toBe('ready');

    const musicClip = container!.querySelector('[data-clip-id="clip_pend_1"]')!;
    await act(async () => musicClip.dispatchEvent(new MouseEvent('contextmenu', { clientX: 180, bubbles: true, cancelable: true })));
    const trimStart = document.querySelector<HTMLButtonElement>('[data-clip-action="trim-start"]');
    expect(trimStart?.textContent).toBe('Trim start here');
    await act(async () => trimStart!.click());
    expect(native.timelineEdit).toHaveBeenLastCalledWith({
      project_id: PROJECT_ID, client_id: CLIENT_ID,
      ops: [{ op: 'trim', id: 'clip_pend_1', edge: 'start', to: 90 }],
    });

    // 5. Right-click voice clip -> Captions -> calls studio_media_transcribe
    const voClipEl = container!.querySelector<HTMLElement>('[data-clip-id="c_vo"]')!;
    await act(async () => {
      voClipEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 160, clientY: 80 }));
    });
    const captionsItem = document.querySelector<HTMLButtonElement>('[role="menuitem"][data-clip-action="captions"]')!;
    expect(captionsItem).not.toBeNull();
    await act(async () => captionsItem.click());
    expect(native.transcribe).toHaveBeenCalledWith({
      project_id: PROJECT_ID,
      client_id: CLIENT_ID,
      request: { kind: 'transcribe', clip: 'c_vo', to_captions: true },
    });
  });
});
