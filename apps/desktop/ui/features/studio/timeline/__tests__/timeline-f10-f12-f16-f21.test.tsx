import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { projectDocFrom, type ProjectDoc } from '@exec-studio/sync';
import type { MediaClip, MotionClip, MotionScene, Timeline, Track } from 'exec-video/model';
import type * as GenerationMod from '../../../../platform/tauri/studio/generation.js';
import type * as MediaMod from '../../../../platform/tauri/studio/media.js';
import type * as TimelineMod from '../../../../platform/tauri/studio/timeline.js';

const mocks = vi.hoisted(() => ({
  lease: vi.fn(async ({ hash }: { hash: string }) => ({ token: `${hash.slice(0, 8)}${'a'.repeat(56)}`, expiresInMs: 60_000 })),
  deriveStatus: vi.fn(async () => ({})),
  generateAudio: vi.fn(async () => ({ generationId: 'gen_retry', total: 1 })),
  timelineEdit: vi.fn(async () => ({ applied: 1, created: [], changed: [], durationF: 90, warnings: [] })),
}));

vi.mock('../../../../platform/tauri/studio/media.js', async (importOriginal) => ({
  ...(await importOriginal<typeof MediaMod>()),
  studioMediaLease: mocks.lease,
  studioMediaDeriveStatus: mocks.deriveStatus,
}));
vi.mock('../../../../platform/tauri/studio/generation.js', async (importOriginal) => ({
  ...(await importOriginal<typeof GenerationMod>()),
  studioGenerateAudio: mocks.generateAudio,
}));
vi.mock('../../../../platform/tauri/studio/timeline.js', async (importOriginal) => ({
  ...(await importOriginal<typeof TimelineMod>()),
  studioTimelineEdit: mocks.timelineEdit,
}));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: vi.fn(async () => () => {}),
}));

import { ClipContextMenu } from '../components/ClipContextMenu.js';
import { ClipInspector } from '../components/ClipInspector.js';
import { SceneEditor } from '../components/SceneEditor.js';
import { resolveFailedAudioRetry } from '../model/generated-audio-placement.js';
import { clearTimelineDockMemory } from '../model/timeline-state.js';
import { usePlayhead, type PlayheadControl } from '../runtime/usePlayhead.js';
import { useTimeline, type UseTimelineResult } from '../runtime/useTimeline.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P_A = 'cp_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const P_B = 'cp_bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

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
  vi.clearAllMocks();
});

describe('Timeline F10.4, F12, F16.2, F18.1, and F21.1 regressions', () => {
  it('F10.4: offers in-place Try again on failed audio clips in ClipContextMenu and ClipInspector', async () => {
    const project = projectDocFrom(new Y.Doc());
    project.doc.transact(() => {
      const rec = new Y.Map<unknown>();
      rec.set('state', 'failed');
      rec.set('placement', { mode: 'timeline', placeholders: [], clip: 'aud_fail' });
      rec.set('request', { kind: 'music', prompt: 'Lo-fi', place: { track: 't_m', start: 0 } });
      project.generations.set('gen_failed_1', rec);
    });
    const track: Track = { id: 't_m', kind: 'music', name: 'Music', order: 0, muted: false, locked: false, gainDb: 0 };
    const clip: MediaClip = {
      id: 'aud_fail', type: 'media', mediaKind: 'audio', track: 't_m', start: 0, dur: 90,
      failed: true, src: null, inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'cover', muteSource: false,
    };
    const timeline: Timeline = { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [track], clips: [clip] };
    expect(resolveFailedAudioRetry(project, timeline, clip)).toEqual({ retryOf: 'gen_failed_1' });

    const onRetry = vi.fn();
    await act(async () => root!.render(
      <div>
        <ClipContextMenu clip={clip} x={10} y={10} locked={false} onRetryAudio={onRetry} onClose={() => {}} />
        <ClipInspector projectId={P_A} clip={clip} track={track} timeline={timeline} assets={[]} ripple={false} onDispatchOps={() => {}} onRetryAudio={() => onRetry(clip)} />
      </div>,
    ));
    await act(async () => document.querySelector<HTMLButtonElement>('[data-clip-action="retry"]')!.click());
    expect(host!.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('Audio generation failed');
    const inspectorRetry = [...host!.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!;
    await act(async () => inspectorRetry.click());
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('F12 & F16.2: scopes leases per project, avoids deriveStatus storms, caps >8 AV clips to 8 leases, and forwards brand colors', async () => {
    const makeProject = (clipCount: number, accent?: { r: number; g: number; b: number }): ProjectDoc => {
      const p = projectDocFrom(new Y.Doc());
      p.doc.transact(() => {
        if (accent) {
          const v = new Y.Map<unknown>([['type', 'COLOR'], ['name', 'accent'], ['value', accent]]);
          p.variables.set('var_1', v);
        }
        const tl = p.doc.getMap('timeline');
        tl.set('settings', new Y.Map<unknown>([['width', 1920], ['height', 1080], ['fps', 30]]));
        const order = new Y.Array<string>(); order.insert(0, ['t_v']); tl.set('trackOrder', order);
        const tracks = new Y.Map<Y.Map<unknown>>();
        tracks.set('t_v', new Y.Map<unknown>([['kind', 'video'], ['name', 'V1'], ['muted', false], ['locked', false], ['gainDb', 0]]));
        tl.set('tracks', tracks);
        const clips = new Y.Map<Y.Map<unknown>>();
        for (let i = 0; i < clipCount; i++) {
          const hash = `${String(i).padStart(2, '0')}${'c'.repeat(38)}`;
          clips.set(`c_${i}`, new Y.Map<unknown>([
            ['type', 'media'], ['mediaKind', 'video'], ['track', 't_v'], ['start', i * 30], ['dur', 30],
            ['src', JSON.stringify({ hash, ext: 'mp4', w: 3840, h: 2160, durationMs: 1000 })],
            ['inMs', 0], ['speed', 1], ['gain', 1], ['fadeInF', 0], ['fadeOutF', 0], ['fit', 'cover'], ['muteSource', true],
          ]));
        }
        tl.set('clips', clips);
      });
      return p;
    };

    const projA = makeProject(10, { r: 1, g: 0.2, b: 0 });
    const projB = makeProject(1);
    let latest!: UseTimelineResult;
    function Harness({ pid, proj, frame }: { readonly pid: string; readonly proj: ProjectDoc; readonly frame: number }) {
      latest = useTimeline(pid, 'c1', proj, undefined, frame, false);
      return null;
    }

    await act(async () => root!.render(<Harness pid={P_A} proj={projA} frame={0} />));
    await act(async () => {});
    expect(mocks.lease).toHaveBeenCalledTimes(8);
    expect(mocks.deriveStatus).toHaveBeenCalledTimes(1);
    expect(latest.plan.brand.colors).toEqual({ accent: `${String.fromCharCode(35)}ff3300` });

    await act(async () => root!.render(<Harness pid={P_A} proj={projA} frame={275} />));
    await act(async () => {});
    expect(mocks.deriveStatus).toHaveBeenCalledTimes(1);
    expect(mocks.lease).toHaveBeenCalledWith({ project_id: P_A, hash: `09${'c'.repeat(38)}` });

    mocks.lease.mockClear();
    await act(async () => root!.render(<Harness pid={P_B} proj={projB} frame={0} />));
    await act(async () => {});
    expect(mocks.lease).toHaveBeenCalledExactlyOnceWith({ project_id: P_B, hash: `00${'c'.repeat(38)}` });
  });

  it('F18.1 & F21.1: ignores paused/scrubbing timeupdates, freezes until playerReady, clamps shrunk durationF, and focuses SceneEditor section', async () => {
    let ph!: PlayheadControl;
    function PhHarness({ dur, ready }: { readonly dur: number; readonly ready: boolean }) {
      ph = usePlayhead({ fps: 30, durationF: dur, pxPerFrame: 2, initialFrame: 50, playerReady: ready });
      return <div ref={ph.playheadRef} />;
    }
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');
    await act(async () => root!.render(<PhHarness dur={100} ready={false} />));
    expect(ph.frame).toBe(50);

    await act(async () => ph.syncFromPlayerSeconds(0));
    expect(ph.frame).toBe(50);

    rafSpy.mockClear();
    await act(async () => ph.play());
    expect(rafSpy).not.toHaveBeenCalled();

    await act(async () => root!.render(<PhHarness dur={20} ready={false} />));
    expect(ph.frame).toBe(20);
    rafSpy.mockRestore();

    const onBack = vi.fn();
    const scene: MotionScene = { revision: 1, width: 1920, height: 1080, layers: [] };
    const sceneClip: MotionClip & { scene: MotionScene } = {
      id: 'm_sc', type: 'motion', track: 't_m', start: 0, dur: 60, blockId: 'editable-scene',
      source: { hash: '1'.repeat(40), ext: 'html' }, revision: 1, params: {}, paramDefs: [], assets: {}, scope: 'full', scene,
    };
    await act(async () => root!.render(
      <SceneEditor clip={sceneClip} settings={{ width: 1920, height: 1080, fps: 30 }} initialFrame={0}
        html="<!doctype html><html><body></body></html>" planHash="ready" previewError={null} preparingPreview={false} retryMotionPreview={undefined}
        editable assets={[]} onBack={onBack} onDispatchOps={async () => ({ applied: 1, created: [], changed: [], durationF: 60, warnings: [] })} />,
    ));
    const sec = host!.querySelector<HTMLElement>('[data-testid="scene-editor"]')!;
    expect(document.activeElement).toBe(sec);
    await act(async () => { sec.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })); });
    expect(onBack).not.toHaveBeenCalled();
    expect(sec.querySelector('button[aria-label="Pause scene"]')).not.toBeNull();
  });
});
