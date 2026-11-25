import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createProjectDoc } from '@exec-studio/sync';
import DockShell from '../components/DockShell.js';
import { clearTimelineDockMemory, recallTimelineState } from '../model/timeline-state.js';

const ipc = vi.hoisted(() => ({
  edit: vi.fn(async () => ({ applied: 1, created: [], changed: ['c1'], durationF: 180, warnings: [] })),
  lease: vi.fn(async () => ({ token: 'f'.repeat(64), expiresInMs: 60_000 })),
  deriveStatus: vi.fn(async () => ({})),
}));

vi.mock('../../../../platform/tauri/studio/timeline.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/timeline.js')>()),
  studioTimelineEdit: ipc.edit,
}));

vi.mock('../../../../platform/tauri/studio/media.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/media.js')>()),
  studioMediaLease: ipc.lease,
  studioMediaDeriveStatus: ipc.deriveStatus,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROJECT_ID = 'cp_11111111-1111-1111-1111-111111111111';
const VIDEO_HASH = 'a'.repeat(40);

let root: Root | undefined;
let container: HTMLDivElement | undefined;

function seedCut(project: ReturnType<typeof createProjectDoc>): void {
  project.doc.transact(() => {
    const tl = project.doc.getMap('timeline');
    tl.set('settings', new Y.Map<unknown>([['width', 1920], ['height', 1080], ['fps', 30]]));
    const order = new Y.Array<string>();
    order.insert(0, ['v1', 'v2']);
    tl.set('trackOrder', order);
    const tracks = new Y.Map<Y.Map<unknown>>();
    tracks.set('v1', new Y.Map<unknown>([['kind', 'video'], ['name', 'Video 1'], ['muted', false], ['locked', false], ['gainDb', 0]]));
    tracks.set('v2', new Y.Map<unknown>([['kind', 'video'], ['name', 'Video 2'], ['muted', false], ['locked', false], ['gainDb', 0]]));
    tl.set('tracks', tracks);
    const clips = new Y.Map<Y.Map<unknown>>();
    clips.set(
      'c1',
      new Y.Map<unknown>([
        ['type', 'media'], ['track', 'v1'], ['start', 30], ['dur', 60], ['name', 'Intro'],
        ['mediaKind', 'video'], ['src', JSON.stringify({ hash: VIDEO_HASH, ext: 'mp4', durationMs: 8000 })],
        ['inMs', 1000], ['speed', 1], ['gain', 1], ['fadeInF', 0], ['fadeOutF', 0], ['fit', 'cover'], ['muteSource', false],
      ]),
    );
    clips.set(
      'c2',
      new Y.Map<unknown>([
        ['type', 'media'], ['track', 'v1'], ['start', 90], ['dur', 60], ['name', 'Outro'],
        ['mediaKind', 'video'], ['src', JSON.stringify({ hash: VIDEO_HASH, ext: 'mp4', durationMs: 8000 })],
        ['inMs', 0], ['speed', 1], ['gain', 1], ['fadeInF', 0], ['fadeOutF', 0], ['fit', 'cover'], ['muteSource', false],
      ]),
    );
    tl.set('clips', clips);
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  clearTimelineDockMemory();
  vi.clearAllMocks();
  Reflect.deleteProperty(document, 'elementFromPoint');
});

async function mount() {
  const project = createProjectDoc({ id: PROJECT_ID, title: 'Endless' });
  seedCut(project);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<DockShell projectId={PROJECT_ID} clientId="client-1" project={project} mode="expanded" modeLocked />);
  });
  return container;
}

describe('The timeline never runs out of room', () => {
  it('ends with an empty lane for a new track, and a clip dropped on it moves to a new track in one batch', async () => {
    const host = await mount();
    const lane = host.querySelector<HTMLElement>('[data-new-track-lane]')!;
    expect(lane).not.toBeNull();
    expect(lane.textContent).toContain('New track');
    const clip = host.querySelector<HTMLElement>('[data-clip-id="c1"]')!;
    Object.defineProperty(document, 'elementFromPoint', { value: () => lane, configurable: true });

    await act(async () => { clip.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 200, clientY: 100, bubbles: true })); });
    await act(async () => { document.dispatchEvent(new PointerEvent('pointermove', { clientX: 300, clientY: 400, buttons: 1, bubbles: true })); });
    expect(host.querySelector('[data-new-track-lane][data-active]')).not.toBeNull();
    await act(async () => { document.dispatchEvent(new PointerEvent('pointerup', { clientX: 300, clientY: 400, bubbles: true })); });

    const [call] = ipc.edit.mock.calls.at(-1) as unknown as [{ ops: { op: string; id?: string; track?: string; kind?: string }[] }];
    expect(call.ops.map((o) => o.op)).toEqual(['track_add', 'move']);
    expect(call.ops[0]).toMatchObject({ kind: 'video' });
    expect(call.ops[1]).toMatchObject({ id: 'c1', track: call.ops[0]!.id });
    expect(host.querySelector('[data-new-track-lane][data-active]')).toBeNull();
  });

  it('keeps a clip where it was when the pointer ends over neither a track nor the new lane', async () => {
    const host = await mount();
    const clip = host.querySelector<HTMLElement>('[data-clip-id="c1"]')!;
    Object.defineProperty(document, 'elementFromPoint', { value: () => document.body, configurable: true });
    await act(async () => { clip.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 200, clientY: 100, bubbles: true })); });
    await act(async () => { document.dispatchEvent(new PointerEvent('pointermove', { clientX: 260, clientY: 100, buttons: 1, bubbles: true })); });
    await act(async () => { document.dispatchEvent(new PointerEvent('pointerup', { clientX: 260, clientY: 100, bubbles: true })); });
    const [call] = ipc.edit.mock.calls.at(-1) as unknown as [{ ops: { op: string; track?: string }[] }];
    expect(call.ops).toHaveLength(1);
    expect(call.ops[0]!.track).toBeUndefined();
  });

  it('a drag carries the clip along when the lanes scroll under a still pointer', async () => {
    const host = await mount();
    const scroller = host.querySelector<HTMLElement>('[data-testid="timeline-track-list"]')!;
    const clip = host.querySelector<HTMLElement>('[data-clip-id="c1"]')!;
    await act(async () => { clip.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 200, clientY: 100, bubbles: true })); });
    scroller.scrollLeft = 100;
    await act(async () => { document.dispatchEvent(new PointerEvent('pointermove', { clientX: 210, clientY: 100, buttons: 1, bubbles: true })); });
    await act(async () => { document.dispatchEvent(new PointerEvent('pointerup', { clientX: 210, clientY: 100, bubbles: true })); });
    const [call] = ipc.edit.mock.calls.at(-1) as unknown as [{ ops: { op: string; start?: number }[] }];
    // 10 px of pointer plus 100 px of scroll at 2 px per frame: 55 frames on from 30.
    expect(call.ops[0]!.start).toBe(85);
  });

  it('lets the tracks area be dragged taller, and remembers it for the project', async () => {
    const host = await mount();
    const pane = () => host.querySelector<HTMLElement>('[aria-label="Resize timeline"]')!.parentElement!;
    expect(pane().style.height).toBe('256px');
    const handle = host.querySelector<HTMLElement>('[aria-label="Resize timeline"]')!;
    await act(async () => { handle.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 10, clientY: 500, bubbles: true })); });
    await act(async () => { document.dispatchEvent(new PointerEvent('pointermove', { clientX: 10, clientY: 420, buttons: 1, bubbles: true })); });
    expect(pane().style.height).toBe('336px');
    await act(async () => { document.dispatchEvent(new PointerEvent('pointerup', { clientX: 10, clientY: 420, bubbles: true })); });
    expect(recallTimelineState(PROJECT_ID)?.dockHeight).toBe(336);
  });
});
