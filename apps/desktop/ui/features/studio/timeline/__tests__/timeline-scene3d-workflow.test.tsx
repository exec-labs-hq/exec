import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProjectDoc, type ProjectDoc } from '@exec-studio/sync';
import type { MotionClip, Timeline, Track } from 'exec-video/model';
import type { Scene3D } from 'exec-video/scene3d';
import { onToastDispatchedForTest } from '../../../../components/toast.js';
import { setMetricTransportForTests } from '../../../../platform/metrics/index.js';
import type * as TauriClient from '../../../../platform/tauri/client.js';
import { AddMenu } from '../components/AddMenu.js';
import { DockSceneHost } from '../components/DockSceneHost.js';
import { DEFAULT_SCENE3D_PRESETS, Scene3DPresetModal } from '../components/Scene3DPresetModal.js';
import { TimelineInspectorPanel } from '../components/TimelineInspectorPanel.js';
import { computeUiMotionVersion, frameToTick } from '../model/scene3d-ui.js';
import { recordMotion3DTelemetry, useMotion3DTelemetry } from '../runtime/useMotion3DTelemetry.js';

const ipc = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../../../../platform/tauri/runtime.js', () => ({ isBrowserPreview: false, mockCommand: vi.fn() }));
vi.mock('../../../../platform/tauri/client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof TauriClient>()),
  invokeFinite: (command: string, args?: Record<string, unknown>) => ipc.invoke(command, args),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROJECT_ID = 'cp_11111111-1111-1111-1111-111111111111';
const [SCENE_HASH, INIT_GLB_HASH, IMPORTED_GLB_HASH] = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)];
const BANNED_JARGON_RE = /\b(sidecar|local service|handshake|transport|rejected|bridge|WriteAcceptance|SIGKILL|SIGTERM|IPC|native process|host unresponsive)\b/i;
const MOTION_TRACK: Track = { id: 't_motion', kind: 'motion', name: 'Motion', order: 0, muted: false, locked: false, gainDb: 0 };

function makeScene3DFixture(): Scene3D {
  return {
    version: 1, rendererAbi: 'motion3d-v1', durationMs: 4000, seed: 42,
    camera: { kind: 'perspective', fovDeg: 45, near: 0.1, far: 100, position: [0, 1.5, 5], target: [0, 0, 0] },
    lights: [{ id: 'light_key', name: 'Key light', kind: 'directional', color: '#ffffff', intensity: 1.5, position: [2, 4, 3] }],
    materials: [
      { id: 'mat_box', name: 'Box matte', preset: 'matte', color: '#3366ff', opacity: 1, roughness: 0.8, metalness: 0.1 },
      { id: 'mat_hero', name: 'Hero metal', preset: 'metallic', color: '#cccccc', opacity: 1, roughness: 0.35, metalness: 0.9 },
    ],
    nodes: [
      { id: 'node_pedestal', name: 'Pedestal', kind: 'primitive', shape: 'box', position: [0, -0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1], materialId: 'mat_box' },
      { id: 'node_hero_glb', name: 'Hero model', kind: 'glb', modelAssetKey: 'model_init', position: [0, 0.5, 0], rotation: [0, 15, 0], scale: [1, 1, 1], materialId: 'mat_hero' },
    ],
    channels: [{
      id: 'ch_cam_pos', targetKind: 'camera', targetId: 'camera', property: 'position',
      keyframes: [{ at: 0, ease: 'ease-in-out', value: [0, 1.5, 5] }, { at: 5000, ease: 'ease-in-out', value: [2, 1.5, 4] }],
    }],
    audioBinding: {
      clipId: 'aud_missing', mode: 'amplitude', required: true, analyzerVersion: 'peaks-v1',
      targetKind: 'node', targetId: 'node_pedestal', property: 'scaleUniform', min: 1, max: 1.25,
    },
  };
}

function makeMotion3DClip(id: string, start: number): MotionClip {
  return {
    id, type: 'motion', track: MOTION_TRACK.id, start, dur: 90, name: `3D Shot ${id}`, blockId: null,
    source: { hash: SCENE_HASH, ext: 'motion3d' }, revision: 1, scope: 'full',
    params: {}, paramDefs: [], assets: { model_init: { hash: INIT_GLB_HASH, ext: 'glb' } },
    sourceGroupId: 'grp_3d', sourceDurationMs: 4000, inMs: 0,
  };
}

describe('Scene3D timeline desktop UI workflow', () => {
  let container: HTMLDivElement | undefined, root: Root | undefined, projectDoc: ProjectDoc | undefined;
  const cleanups: Array<() => void> = [];

  const renderNode = (node: React.ReactNode) => {
    if (!container) { container = document.createElement('div'); document.body.append(container); root = createRoot(container); }
    return act(async () => {
      root!.render(node);
    });
  };
  /** The 3D UI is React.lazy: wait for its chunk instead of sleeping. */
  // The node can exist before React has run its passive effects, and the numeric fields attach their change
  // listeners in an effect. Flushing here keeps a test from firing an event into a field that is not listening yet.
  const chunkReady = async (selector: string) => {
    await vi.waitFor(() => {
      if (!container?.querySelector(selector) && !document.body.querySelector(selector)) throw new Error(`pending ${selector}`);
    }, { timeout: 10_000, interval: 25 });
    await act(async () => {});
  };
  const click = (el: HTMLElement) => act(async () => {
    el.click();
    await Promise.resolve(); await Promise.resolve();
  });
  // The inspector coalesces patches for PATCH_COALESCE_MS (250). A fixed 300 ms sleep left a 50 ms margin and
  // failed on loaded runners, so wait for the call itself.
  const waitFor = (assertion: () => void) => act(async () => { await vi.waitFor(assertion, { timeout: 5_000, interval: 25 }); });
  const patchCalls = () => ipc.invoke.mock.calls.filter(([cmd]) => cmd === 'studio_motion3d_patch');
  const commitNumber = (el: HTMLInputElement, value: string) => act(async () => {
    el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); await Promise.resolve();
  });

  beforeEach(() => {
    ipc.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'studio_motion3d_presets') return { presets: DEFAULT_SCENE3D_PRESETS };
      if (cmd === 'studio_motion3d_create_preset') return { clipId: 'clip_3d_created', version: 'v1', sourceHash: SCENE_HASH, durationF: 135 };
      if (cmd === 'studio_motion3d_import_glb') return { canceled: false, hash: IMPORTED_GLB_HASH, ext: 'glb', bytes: 4096, label: 'hero.glb' };
      if (cmd === 'studio_motion3d_patch') return { clip: 'c_3d_1', version: 'v2', sourceHash: SCENE_HASH, revision: 2, affectedClips: ['c_3d_1'] };
      throw new Error(`Unexpected Tauri command: ${cmd}`);
    });
  });

  afterEach(async () => {
    while (cleanups.length > 0) cleanups.pop()?.();
    await act(async () => root?.unmount());
    container?.remove();
    projectDoc?.doc.destroy();
    root = undefined; container = undefined; projectDoc = undefined;
    ipc.invoke.mockReset();
    vi.clearAllMocks();
  });

  it('shows the 3D scene tile in AddMenu and creates a preset clip via Scene3DPresetModal', async () => {
    await renderNode(<AddMenu placement="above" compact={false} motionOpen={false} onToggleMotion={() => {}} />);
    await click(container!.querySelector<HTMLButtonElement>('button[aria-label="Add to cut"]')!);
    expect(document.body.querySelector('[data-testid="add-3d-scene-tile"]')).toBeNull();

    const onAddScene3D = vi.fn();
    await renderNode(<AddMenu key="with-3d" placement="above" compact={false} motionOpen={false} onAddScene3D={onAddScene3D} onToggleMotion={() => {}} />);
    await click(container!.querySelector<HTMLButtonElement>('button[aria-label="Add to cut"]')!);
    const tile = document.body.querySelector<HTMLButtonElement>('[data-testid="add-3d-scene-tile"]')!;
    expect(tile.getAttribute('aria-label')).toBe('3D scene');
    await click(tile);
    expect(onAddScene3D).toHaveBeenCalledOnce();

    const onCreated = vi.fn(), onClose = vi.fn();
    await renderNode(
      <Scene3DPresetModal open projectId={PROJECT_ID} clientId="ui-client" playheadFrame={45} onCreated={onCreated} onClose={onClose} />,
    );
    expect(document.body.querySelector('[data-testid="scene3d-preset-product-orbit"]')?.textContent).toContain('Product orbit');
    expect(document.body.querySelector('[data-testid="scene3d-preset-cards-in-depth"]')?.textContent).toContain('Cards in depth');
    expect(document.body.querySelector('[data-testid="scene3d-preset-audio-pulse"]')?.textContent).toContain('Audio pulse');

    const cardsPreset = document.body.querySelector<HTMLButtonElement>('[data-testid="scene3d-preset-cards-in-depth"]')!;
    await click(cardsPreset);
    expect(cardsPreset.getAttribute('aria-checked')).toBe('true');
    await click(document.body.querySelector<HTMLButtonElement>('button[type="submit"]')!);
    expect(ipc.invoke).toHaveBeenCalledWith('studio_motion3d_create_preset', {
      project_id: PROJECT_ID, client_id: 'ui-client', preset_id: 'cards-in-depth', playhead_frame: 45,
    });
    expect(onCreated).toHaveBeenCalledExactlyOnceWith('clip_3d_created');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('routes .motion3d clips to Scene3DInspector for camera, node/material, GLB import, missing audio, and shared scope', async () => {
    const clip1 = makeMotion3DClip('c_3d_1', 0), clip2 = makeMotion3DClip('c_3d_2', 90);
    const expectedVersion = computeUiMotionVersion(clip1);
    const scene = makeScene3DFixture();
    const timeline: Timeline = { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [MOTION_TRACK], clips: [clip1, clip2] };

    await renderNode(
      <TimelineInspectorPanel projectId={PROJECT_ID} clientId="insp-client" timeline={timeline} selection={new Set([clip1.id])}
        selectedTrackId={null} assets={[]} ripple={false} motionFragments={{ [SCENE_HASH]: JSON.stringify(scene) }} onDispatchOps={() => {}} />,
    );

    await chunkReady('[data-testid="timeline-scene3d-inspector"]');
    const inspector = container!.querySelector<HTMLElement>('[data-testid="timeline-scene3d-inspector"]')!;
    expect(inspector).not.toBeNull();
    expect(inspector.textContent).toContain('Soundtrack clip missing - relink before export');

    const singleScope = inspector.querySelector<HTMLButtonElement>('[data-scope="single"]')!;
    const allScope = inspector.querySelector<HTMLButtonElement>('[data-scope="all"]')!;
    expect(singleScope.textContent).toBe('This placement');
    expect(allScope.textContent).toBe('All 2 placements');

    await commitNumber(inspector.querySelector<HTMLInputElement>('input[aria-label="Camera FOV"]')!, '60');
    await waitFor(() => expect(ipc.invoke).toHaveBeenLastCalledWith('studio_motion3d_patch', {
      project_id: PROJECT_ID, client_id: 'insp-client', clip_id: 'c_3d_1', expected_version: expectedVersion,
      shared_scope: 'single', ops: [{ op: 'set_camera', patch: { fovDeg: 60 } }],
    }));

    await click(allScope);
    expect(allScope.getAttribute('aria-checked')).toBe('true');
    await click(inspector.querySelector<HTMLButtonElement>('[data-cam-kind="orthographic"]')!);
    await waitFor(() => expect(ipc.invoke).toHaveBeenLastCalledWith('studio_motion3d_patch', {
      project_id: PROJECT_ID, client_id: 'insp-client', clip_id: 'c_3d_1', expected_version: expectedVersion,
      shared_scope: 'all', ops: [{ op: 'set_camera', patch: { kind: 'orthographic', orthoHeight: 5 } }],
    }));

    await click(singleScope);
    const heroNodeBtn = [...inspector.querySelectorAll<HTMLButtonElement>('ul[aria-label="3D objects"] button')]
      .find((btn) => btn.textContent?.includes('Hero model'))!;
    await click(heroNodeBtn);
    expect(heroNodeBtn.getAttribute('aria-pressed')).toBe('true');

    await commitNumber(inspector.querySelector<HTMLInputElement>('input[aria-label="Material roughness"]')!, '0.15');
    await waitFor(() => expect(ipc.invoke).toHaveBeenLastCalledWith('studio_motion3d_patch', {
      project_id: PROJECT_ID, client_id: 'insp-client', clip_id: 'c_3d_1', expected_version: expectedVersion,
      shared_scope: 'single', ops: [{ op: 'set_material', materialId: 'mat_hero', patch: { roughness: 0.15 } }],
    }));

    await click([...inspector.querySelectorAll<HTMLButtonElement>('button')].find((btn) => btn.textContent?.includes('Replace model'))!);
    const expectedKey = `model_${IMPORTED_GLB_HASH.slice(0, 8)}`;
    expect(ipc.invoke).toHaveBeenCalledWith('studio_motion3d_import_glb', { project_id: PROJECT_ID });
    expect(ipc.invoke).toHaveBeenLastCalledWith('studio_motion3d_patch', {
      project_id: PROJECT_ID, client_id: 'insp-client', clip_id: 'c_3d_1', expected_version: expectedVersion,
      shared_scope: 'single', assets: { [expectedKey]: { hash: IMPORTED_GLB_HASH, ext: 'glb', bytes: 4096 } },
      ops: [{ op: 'set_node', nodeId: 'node_hero_glb', patch: { modelAssetKey: expectedKey } }],
    });
  });

  it('opens Scene3DEditor via DockSceneHost, adds and nudges keyframes in Scene3DTimelineLanes, and returns on Back', async () => {
    projectDoc = createProjectDoc({ id: PROJECT_ID, title: '3D Cut' });
    const clip = makeMotion3DClip('c_3d_1', 0), scene = makeScene3DFixture(), onBack = vi.fn();
    const timeline: Timeline = { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [MOTION_TRACK], clips: [clip] };
    const playheadTick = frameToTick(30, scene.durationMs, 30);

    await renderNode(
      <DockSceneHost projectId={PROJECT_ID} clientId="editor-client" motionFragments={{ [SCENE_HASH]: JSON.stringify(scene) }}
        clip={clip} timeline={timeline} initialFrame={30} scenePreview={null} preparingPreview={false}
        retryMotionPreview={undefined} canEditTimeline assets={[]} project={projectDoc} editor={null}
        onBack={onBack} onDispatchOps={async () => ({ applied: 0, created: [], changed: [], durationF: 90, warnings: [] })} />,
    );

    await chunkReady('[data-testid="scene3d-editor"]');
    const editorEl = container!.querySelector<HTMLElement>('[data-testid="scene3d-editor"]')!;
    expect(editorEl).not.toBeNull();

    await click(editorEl.querySelector<HTMLButtonElement>('[data-testid="scene3d-add-camera-keyframe"]')!);
    expect(ipc.invoke).toHaveBeenLastCalledWith('studio_motion3d_patch', expect.objectContaining({
      clip_id: 'c_3d_1',
      ops: [expect.objectContaining({ op: 'upsert_keyframe', targetKind: 'camera', targetId: 'camera', property: 'position', at: playheadTick })],
    }));

    await click(editorEl.querySelector<HTMLButtonElement>('[data-testid="scene3d-add-object-keyframe"]')!);
    expect(ipc.invoke).toHaveBeenLastCalledWith('studio_motion3d_patch', expect.objectContaining({
      clip_id: 'c_3d_1',
      ops: [{ op: 'upsert_keyframe', targetKind: 'node', targetId: 'node_pedestal', property: 'position', at: playheadTick, ease: 'ease-in-out', value: [0, -0.5, 0] }],
    }));

    const pin = editorEl.querySelector<HTMLButtonElement>(`[data-testid="scene3d-kf-ch_cam_pos-${playheadTick}"]`)!;
    await act(async () => { pin.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); await Promise.resolve(); });
    expect(ipc.invoke).toHaveBeenLastCalledWith('studio_motion3d_patch', expect.objectContaining({
      ops: [{ op: 'move_keyframe', channelId: 'ch_cam_pos', fromAt: playheadTick, toAt: playheadTick + 100 }],
    }));

    await click([...editorEl.querySelectorAll<HTMLButtonElement>('nav[aria-label="Timeline location"] button')].find((b) => b.textContent?.includes('Back'))!);
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('coalesces rapid inspector edits into one patch so a held arrow key writes one scene blob', async () => {
    projectDoc = createProjectDoc({ id: PROJECT_ID, title: '3D Cut' });
    const clip = makeMotion3DClip('c_3d_1', 0), scene = makeScene3DFixture();
    const timeline: Timeline = { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [MOTION_TRACK], clips: [clip] };
    await renderNode(
      <TimelineInspectorPanel projectId={PROJECT_ID} clientId="insp-client" timeline={timeline} selection={new Set([clip.id])}
        selectedTrackId={null} assets={[]} ripple={false} motionFragments={{ [SCENE_HASH]: JSON.stringify(scene) }} onDispatchOps={() => {}} />,
    );
    await chunkReady('[data-testid="timeline-scene3d-inspector"]');
    const fov = container!.querySelector<HTMLInputElement>('input[aria-label="Camera FOV"]')!;
    const before = ipc.invoke.mock.calls.filter(([cmd]) => cmd === 'studio_motion3d_patch').length;
    for (const value of ['50', '52', '54']) await commitNumber(fov, value);
    expect(ipc.invoke.mock.calls.filter(([cmd]) => cmd === 'studio_motion3d_patch')).toHaveLength(before);
    await waitFor(() => expect(patchCalls()).toHaveLength(before + 1));
    const patches = patchCalls();
    expect((patches.at(-1)![1] as { ops: unknown[] }).ops).toHaveLength(3);
  });

  it('records motion3d telemetry metrics and dispatches jargon-free, em-dash-free toasts with clean teardown', async () => {
    const recorded: Array<{ name: string; labels: Readonly<Record<string, string>>; value: number }> = [];
    const toasts: Array<{ body: string; uniqueID: string }> = [];
    cleanups.push(
      setMetricTransportForTests((ev) => recorded.push(ev)),
      onToastDispatchedForTest((ev) => toasts.push({ body: ev.body, uniqueID: ev.uniqueID })),
    );
    function TelemetryProbe() { const hostRef = useRef<HTMLDivElement | null>(null); useMotion3DTelemetry(hostRef); return <div ref={hostRef}><iframe title="realm" srcDoc="<!doctype html>" /></div>; }

    await renderNode(<TelemetryProbe />);
    const hostedFrame = document.querySelector('iframe')!;
    expect(recordMotion3DTelemetry({ source: 'other', protocolVersion: 1, event: 'gpu_unavailable' })).toBe(false);
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        source: hostedFrame.contentWindow,
        data: { source: 'exec-motion3d-telemetry', protocolVersion: 1, event: 'gpu_unavailable', scrubMs: 250 },
      }));
    });
    expect(recorded).toContainEqual({ name: 'exec_video_motion3d_events_total', labels: { event: 'gpu_unavailable' }, value: 1 });
    expect(recorded).toContainEqual({ name: 'exec_video_motion3d_scrub_duration_seconds', labels: {}, value: 0.25 });
    expect(toasts).toHaveLength(1);
    expect(toasts[0]!.uniqueID).toBe('motion3d:gpu-unavailable');
    expect(toasts[0]!.body).not.toMatch(BANNED_JARGON_RE);
    expect(toasts[0]!.body).not.toContain('\u2014');

    await act(async () => root?.unmount());
    root = undefined; recorded.length = 0; toasts.length = 0;
    window.dispatchEvent(new MessageEvent('message', { data: { source: 'exec-motion3d-telemetry', protocolVersion: 1, event: 'gpu_unavailable' } }));
    expect(recorded).toHaveLength(0);
    expect(toasts).toHaveLength(0);
  });
});
