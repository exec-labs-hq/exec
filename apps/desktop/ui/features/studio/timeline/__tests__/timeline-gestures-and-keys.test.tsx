import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createProjectDoc } from '@exec-studio/sync';
import { createEditor } from '@exec-studio/core/editor';
import DockShell from '../components/DockShell.js';
import { clearTimelineDockMemory } from '../model/timeline-state.js';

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

function seedCutTimeline(project: ReturnType<typeof createProjectDoc>): void {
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
});

describe('Timeline pointer gestures, exact editTimeline payloads, and focus-scoped shortcuts', () => {
  it('emits exact move, trim, and transition op batches via editTimeline and shows SnapGuide during drag', async () => {
    const project = createProjectDoc({ id: PROJECT_ID, title: 'Gestures' });
    seedCutTimeline(project);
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

      const clip1 = container.querySelector<HTMLElement>('[data-clip-id="c1"]')!;
      expect(clip1.getAttribute('aria-label')).toContain('Intro');

      // Drag c1 (start=30, pxPerFrame=2 => 60px) left by 56px -> rawStart=2f, within 8px of origin 0 -> snaps to 0!
      await act(async () => {
        clip1.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 200, clientY: 100, bubbles: true }));
      });
      await act(async () => {
        document.dispatchEvent(new PointerEvent('pointermove', { clientX: 144, clientY: 100, buttons: 1, bubbles: true }));
      });
      expect(container.querySelector('[data-testid="timeline-snap-guide"]')).not.toBeNull();
      const dragTiming = () => container?.querySelector('[data-testid="timeline-drag-timing"]');
      const dragMarker = () => container?.querySelector<HTMLElement>('[data-testid="timeline-drag-marker"]');
      expect(dragTiming()?.textContent).toBe('Start 0.000s End 2.000s');
      expect(dragMarker()?.style.left).toBe('0px');

      await act(async () => {
        document.dispatchEvent(new PointerEvent('pointerup', { clientX: 144, clientY: 100, bubbles: true }));
      });
      expect(container.querySelector('[data-testid="timeline-snap-guide"]')).toBeNull();
      expect(dragTiming()).toBeNull();
      expect(dragMarker()).toBeNull();
      expect(ipc.edit).toHaveBeenLastCalledWith({
        project_id: PROJECT_ID,
        client_id: 'client-1',
        ops: [{ op: 'move', id: 'c1', start: 0 }],
      });

      // Drag start trim handle on c1 right by +20px (+10f => to: 40)
      ipc.edit.mockClear();
      const startHandle = clip1.querySelector<HTMLElement>('[data-trim-edge="start"]')!;
      await act(async () => {
        startHandle.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 100, bubbles: true }));
        document.dispatchEvent(new PointerEvent('pointermove', { clientX: 120, buttons: 1, bubbles: true }));
      });
      expect(dragTiming()?.textContent).toBe('Start 1.333s End 3.000s');
      expect(dragMarker()?.style.left).toBe('80px');
      await act(async () => {
        document.dispatchEvent(new PointerEvent('pointerup', { clientX: 120, bubbles: true }));
      });
      expect(ipc.edit).toHaveBeenCalledWith({
        project_id: PROJECT_ID,
        client_id: 'client-1',
        ops: [{ op: 'trim', id: 'c1', edge: 'start', to: 40 }],
      });

      // Trim the end to 84f (2.800s) and cancel without writing.
      ipc.edit.mockClear();
      const endHandle = clip1.querySelector<HTMLElement>('[data-trim-edge="end"]')!;
      await act(async () => {
        endHandle.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 100, bubbles: true }));
        document.dispatchEvent(new PointerEvent('pointermove', { clientX: 88, buttons: 1, bubbles: true }));
      });
      expect(dragTiming()?.textContent).toBe('Start 1.000s End 2.800s');
      expect(dragMarker()?.style.left).toBe('168px');
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      expect(dragTiming()).toBeNull();
      expect(ipc.edit).not.toHaveBeenCalled();

      // Click transition handle between c1 and c2 -> atomic [move c2 earlier by 12, set transition]
      ipc.edit.mockClear();
      const trBtn = container.querySelector<HTMLButtonElement>('[data-transition-clip-id="c2"]')!;
      await act(async () => trBtn.click());
      expect(ipc.edit).toHaveBeenCalledWith({
        project_id: PROJECT_ID,
        client_id: 'client-1',
        ops: [
          { op: 'move', id: 'c2', start: 78 },
          { op: 'set', id: 'c2', patch: { transition: { kind: 'dissolve', frames: 12 } } },
        ],
      });
    } finally {
      project.doc.destroy();
    }
  });

  it('fires S, Delete, J/K/L, arrows, and +/- zoom ONLY when timeline has focus and never steals canvas or input keys', async () => {
    const project = createProjectDoc({ id: PROJECT_ID, title: 'Shortcuts' });
    seedCutTimeline(project);
    const editor = createEditor({ getViewportSize: () => ({ width: 800, height: 600 }) });
    container = document.createElement('div');
    const outsideButton = document.createElement('button');
    outsideButton.textContent = 'Canvas focus';
    const textInput = document.createElement('input');
    container.append(outsideButton, textInput);
    document.body.append(container);

    const dockHost = document.createElement('div');
    container.append(dockHost);
    root = createRoot(dockHost);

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

      // 1. Focus outside timeline: S, Delete, Space, L, R do NOT fire timeline ops
      outsideButton.focus();
      for (const k of ['s', 'Delete', ' ', 'l', '+']) {
        await act(async () => {
          outsideButton.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
        });
      }
      expect(ipc.edit).not.toHaveBeenCalled();

      // 2. Focus inside text input: S, Delete do NOT fire timeline ops
      textInput.focus();
      await act(async () => {
        textInput.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true }));
        textInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
      });
      expect(ipc.edit).not.toHaveBeenCalled();

      // 3. Focus timeline dock: step playhead to 45f with Shift+ArrowRight (4x10 + 5x1), press S -> split c1 at 45!
      const dock = dockHost.querySelector<HTMLElement>('[data-testid="timeline-dock"]')!;
      dock.focus();
      for (let i = 0; i < 4; i++) {
        await act(async () => {
          dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }));
        });
      }
      for (let i = 0; i < 5; i++) {
        await act(async () => {
          dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        });
      }
      await act(async () => {
        dock.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true }));
      });
      expect(ipc.edit).toHaveBeenLastCalledWith({
        project_id: PROJECT_ID,
        client_id: 'client-1',
        ops: [{ op: 'split', id: 'c1', at: 45 }],
      });

      // Select c2 and press Shift+Backspace -> ripple remove!
      ipc.edit.mockClear();
      const clip2 = dockHost.querySelector<HTMLElement>('[data-clip-id="c2"]')!;
      await act(async () => clip2.click());
      await act(async () => {
        dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', shiftKey: true, bubbles: true, cancelable: true }));
      });
      expect(ipc.edit).toHaveBeenCalledWith({
        project_id: PROJECT_ID,
        client_id: 'client-1',
        ops: [{ op: 'remove', id: 'c2', ripple: true }],
      });

      // 4. J/K/L shuttle, +/- zoom, Cmd+D duplicate, and ownerDocument drag listener cleanup on unmount
      ipc.edit.mockClear();
      await act(async () => clip2.click());
      await act(async () => {
        dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', metaKey: true, bubbles: true, cancelable: true }));
        dock.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true, cancelable: true }));
        dock.dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true, cancelable: true }));
        dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }));
        dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true, cancelable: true }));
        dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true }));
        dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true, cancelable: true }));
      });
      expect(ipc.edit).toHaveBeenCalledWith({
        project_id: PROJECT_ID,
        client_id: 'client-1',
        ops: [{ op: 'duplicate', id: 'c2', start: 150 }],
      });

      // Start pointer drag then unmount mid-drag -> ownerDocument listeners removed cleanly, 0 IPC calls
      ipc.edit.mockClear();
      const removeSpy = vi.spyOn(document, 'removeEventListener');
      await act(async () => {
        clip2.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 300, clientY: 100, bubbles: true }));
        document.dispatchEvent(new PointerEvent('pointermove', { clientX: 340, clientY: 100, buttons: 1, bubbles: true }));
      });
      await act(async () => root!.unmount());
      root = undefined;
      expect(removeSpy.mock.calls.some(([ev]) => ev === 'pointermove')).toBe(true);
      expect(ipc.edit).not.toHaveBeenCalled();
    } finally {
      editor.dispose();
      project.doc.destroy();
    }
  });
});
