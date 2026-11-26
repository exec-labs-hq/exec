import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  encodePlayerPopoutPayload,
  parsePlayerPopoutPayload,
  playerPopoutTabId,
} from '../../runtime/popout-payload.js';
import DockShell from '../components/DockShell.js';
import PlayerPopout from '../components/PlayerPopout.js';
import { clearTimelineDockMemory, recallTimelineState } from '../model/timeline-state.js';
import { chooseTimelineOption } from './timeline-options-helpers.js';
import { SL08_PROJECT_A, SL08_PROJECT_B, createSeededTimelineProject } from './timeline-sl08-fixtures.js';

const native = vi.hoisted(() => ({
  popoutOpen: vi.fn(async () => {}),
  popoutRequestReturn: vi.fn(async () => {}),
  popoutReturn: vi.fn(async () => {}),
  emitPlayhead: vi.fn(async () => {}),
  projectOpen: vi.fn(),
  projectClose: vi.fn(async () => ({})),
  lease: vi.fn(async () => ({ token: 'f'.repeat(64), expiresInMs: 60_000 })),
  deriveStatus: vi.fn(async () => ({})),
  edit: vi.fn(async () => ({ applied: 1, created: [], changed: [], durationF: 90, warnings: [] })),
  listeners: new Map<string, Set<(payload: unknown) => void>>(),
}));

vi.mock('../../../../platform/tauri/studio/popout.js', () => ({
  studioPopoutOpen: native.popoutOpen,
  studioPopoutRequestReturn: native.popoutRequestReturn,
  studioPopoutReturn: native.popoutReturn,
  studioPopoutReportTabChange: vi.fn(async () => {}),
  studioPopoutEmitPlayhead: native.emitPlayhead,
}));

vi.mock('../../../../platform/tauri/studio/projects.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/projects.js')>()),
  studioProjectOpen: native.projectOpen,
  studioProjectClose: native.projectClose,
}));

vi.mock('../../../../platform/tauri/studio/media.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/media.js')>()),
  studioMediaLease: native.lease,
  studioMediaDeriveStatus: native.deriveStatus,
}));

vi.mock('../../../../platform/tauri/studio/timeline.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/timeline.js')>()),
  studioTimelineEdit: native.edit,
}));

vi.mock('../../../../platform/tauri/window.js', () => ({
  isWindowFullscreen: vi.fn(async () => false),
  onWindowResized: vi.fn(async () => () => {}),
  startWindowDragging: vi.fn(async () => {}),
  toggleWindowMaximize: vi.fn(async () => {}),
}));

vi.mock('../../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, cb: (payload: unknown) => void) => {
    let bucket = native.listeners.get(name);
    if (!bucket) {
      bucket = new Set();
      native.listeners.set(name, bucket);
    }
    bucket.add(cb);
    return () => {
      bucket?.delete(cb);
    };
  }),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function emitEvent(name: string, payload: unknown): void {
  for (const cb of [...(native.listeners.get(name) ?? [])]) cb(payload);
}

let rootA: Root | undefined;
let rootB: Root | undefined;
let hostA: HTMLDivElement | undefined;
let hostB: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => {
    rootA?.unmount();
    rootB?.unmount();
  });
  rootA = undefined;
  rootB = undefined;
  hostA?.remove();
  hostB?.remove();
  hostA = undefined;
  hostB = undefined;
  native.listeners.clear();
  clearTimelineDockMemory();
  vi.clearAllMocks();
});

describe('SL08 Expanded layout, PlayerPopout single-instance & listener cleanup, and timeline_verify header status', () => {
  it('toggles Expanded layout via Shift+T and the Expand control, renders the edit toolbar + PlayerSurface, and persists per project', async () => {
    const projectA = createSeededTimelineProject(SL08_PROJECT_A, 'Project A', false);
    const projectB = createSeededTimelineProject(SL08_PROJECT_B, 'Project B', true);

    function Harness() {
      const [pid, setPid] = useState(SL08_PROJECT_A);
      const cur = pid === SL08_PROJECT_A ? projectA : projectB;
      return (
        <div>
          <button type="button" data-testid="to-b" onClick={() => setPid(SL08_PROJECT_B)}>B</button>
          <DockShell projectId={pid} clientId="client-1" project={cur} />
        </div>
      );
    }

    hostA = document.createElement('div');
    document.body.append(hostA);
    rootA = createRoot(hostA);
    try {
      await act(async () => rootA!.render(<Harness />));
      expect(hostA.querySelector('[data-testid="timeline-verify-status"]')!.textContent).toContain('Ready');
      expect(hostA.querySelector('[data-testid="timeline-edit-toolbar"]')).toBeNull();

      await act(async () => hostA!.querySelector<HTMLButtonElement>('button[aria-label="Expand timeline"]')!.click());
      expect(recallTimelineState(SL08_PROJECT_A)?.mode).toBe('expanded');
      expect(hostA.querySelector('[data-testid="timeline-edit-toolbar"]')).not.toBeNull();
      expect(hostA.querySelector('[data-testid="timeline-player-surface"]')).not.toBeNull();

      await act(async () => hostA!.querySelector<HTMLButtonElement>('[data-testid="to-b"]')!.click());
      expect(recallTimelineState(SL08_PROJECT_B)?.mode ?? 'dock').toBe('dock');
      expect(hostA.querySelector('[data-testid="timeline-edit-toolbar"]')).toBeNull();
      expect(hostA.querySelector('[data-testid="timeline-verify-status"]')!.textContent).toMatch(/1 warning/i);
      await act(async () => hostA!.querySelector<HTMLButtonElement>('[data-testid="timeline-verify-status"]')!.click());
      expect(document.body.textContent).toContain('Nothing blocking - 1 to review');
      await act(async () => hostA!.querySelector<HTMLButtonElement>('[data-testid="timeline-verify-status"]')!.click());

      const dockEl = hostA.querySelector<HTMLElement>('[data-testid="timeline-dock"]')!;
      dockEl.focus();
      await act(async () => {
        dockEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'T', shiftKey: true, bubbles: true, cancelable: true }));
      });
      expect(recallTimelineState(SL08_PROJECT_B)?.mode).toBe('expanded');
      expect(hostA.querySelector('[data-testid="timeline-edit-toolbar"]')).not.toBeNull();
    } finally {
      projectA.doc.destroy();
      projectB.doc.destroy();
    }
  });

  it('keeps the editor layout fixed: expanded, with no collapse control and no Shift+T toggle', async () => {
    const project = createSeededTimelineProject(SL08_PROJECT_A, 'Project A', false);
    hostA = document.createElement('div');
    document.body.append(hostA);
    rootA = createRoot(hostA);
    try {
      await act(async () => rootA!.render(<DockShell projectId={SL08_PROJECT_A} clientId="client-1" project={project} mode="expanded" modeLocked />));
      expect(hostA.querySelector('[data-testid="timeline-edit-toolbar"]')).not.toBeNull();
      expect(hostA.querySelector('button[aria-label="Collapse timeline"]')).toBeNull();
      // The dock itself keeps its height; only the tracks area under the preview has a divider.
      expect(hostA.querySelector('[data-testid="timeline-dock"] > [role="separator"]')).toBeNull();

      const dockEl = hostA.querySelector<HTMLElement>('[data-testid="timeline-dock"]')!;
      dockEl.focus();
      await act(async () => {
        dockEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'T', shiftKey: true, bubbles: true, cancelable: true }));
      });
      expect(dockEl.getAttribute('data-timeline-mode')).toBe('expanded');
      expect(recallTimelineState(SL08_PROJECT_A)?.mode ?? 'expanded').toBe('expanded');
    } finally {
      project.doc.destroy();
    }
  });

  it('keeps at most ONE live PlayerSurface across dock and PlayerPopout, syncs playhead, and leaves 0 listeners on close (Law 3)', async () => {
    const project = createSeededTimelineProject(SL08_PROJECT_A, 'Cut', false);
    const encodedUpdate = Buffer.from(Y.encodeStateAsUpdate(project.doc)).toString('base64');
    native.projectOpen.mockResolvedValue({ projectId: SL08_PROJECT_A, title: 'Cut', update: encodedUpdate, history: { canUndo: false, canRedo: false }, conflict: null });

    const rawPayload = encodePlayerPopoutPayload({ projectId: SL08_PROJECT_A, view: 'player', accountKey: 'user_1', threadId: 'th_1', slug: 'cut', title: 'Cut' });
    const parsed = parsePlayerPopoutPayload(rawPayload);
    expect(parsed).toMatchObject({ projectId: SL08_PROJECT_A, view: 'player' });

    hostA = document.createElement('div');
    hostB = document.createElement('div');
    document.body.append(hostA, hostB);
    rootA = createRoot(hostA);
    rootB = createRoot(hostB);

    const activeDocListeners = new Set<EventListenerOrEventListenerObject>();
    const activeWinListeners = new Set<EventListenerOrEventListenerObject>();
    const origDocAdd = document.addEventListener.bind(document);
    const origDocRem = document.removeEventListener.bind(document);
    const origWinAdd = window.addEventListener.bind(window);
    const origWinRem = window.removeEventListener.bind(window);
    let trackingPopout = false;
    const docAddSpy = vi.spyOn(document, 'addEventListener').mockImplementation((type, fn, opts) => {
      if (trackingPopout && type !== 'selectionchange' && typeof fn === 'function') activeDocListeners.add(fn);
      origDocAdd(type, fn, opts);
    });
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener').mockImplementation((type, fn, opts) => {
      if (typeof fn === 'function') activeDocListeners.delete(fn);
      origDocRem(type, fn, opts);
    });
    const winAddSpy = vi.spyOn(window, 'addEventListener').mockImplementation((type, fn, opts) => {
      if (trackingPopout && typeof fn === 'function') activeWinListeners.add(fn);
      origWinAdd(type, fn, opts);
    });
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener').mockImplementation((type, fn, opts) => {
      if (typeof fn === 'function') activeWinListeners.delete(fn);
      origWinRem(type, fn, opts);
    });

    try {
      await act(async () => {
        rootA!.render(<DockShell projectId={SL08_PROJECT_A} clientId="client-console" project={project} popoutContext={{ accountKey: 'user_1', threadId: 'th_1', slug: 'cut', title: 'Cut' }} height={240} onHeightChange={() => {}} />);
      });
      expect(hostA.querySelectorAll('hyperframes-player')).toHaveLength(1);

      await chooseTimelineOption(hostA, 'Pop out player');
      expect(native.popoutOpen).toHaveBeenCalledWith(playerPopoutTabId(SL08_PROJECT_A), expect.stringContaining('"view":"player"'));
      expect(hostA.querySelectorAll('hyperframes-player')).toHaveLength(0);

      trackingPopout = true;
      await act(async () => rootB!.render(<PlayerPopout payload={parsed!} />));
      expect(hostA.querySelectorAll('hyperframes-player').length + hostB.querySelectorAll('hyperframes-player').length).toBe(1);
      expect(activeDocListeners.size).toBeGreaterThan(0);

      await act(async () => emitEvent('studio://player-playhead', { projectId: SL08_PROJECT_A, frame: 60, playing: false, source: 'popout' }));
      expect(hostA.querySelector('[data-testid="timeline-time-readout"]')!.textContent).toContain('00:02:00');

      await act(async () => emitEvent('studio://popout-close-requested', {}));
      expect(native.projectClose).toHaveBeenCalledWith(expect.objectContaining({ project_id: SL08_PROJECT_A }));
      expect(native.popoutReturn).toHaveBeenCalledTimes(1);

      await act(async () => { rootB!.unmount(); rootB = undefined; });
      trackingPopout = false;
      expect(activeDocListeners.size).toBe(0);
      expect(activeWinListeners.size).toBe(0);
      expect(hostB.querySelectorAll('hyperframes-player')).toHaveLength(0);

      await act(async () => emitEvent('studio://popout-returned', { tabId: playerPopoutTabId(SL08_PROJECT_A) }));
      expect(hostA.querySelectorAll('hyperframes-player')).toHaveLength(1);

      // Unmounting DockShell while popped out requests popout return so no orphaned client/player remains
      native.popoutRequestReturn.mockClear();
      await chooseTimelineOption(hostA, 'Pop out player');
      expect(native.popoutRequestReturn).not.toHaveBeenCalled();
      await act(async () => { rootA!.unmount(); rootA = undefined; });
      expect(native.popoutRequestReturn).toHaveBeenCalledWith(playerPopoutTabId(SL08_PROJECT_A));
    } finally {
      docAddSpy.mockRestore();
      docRemoveSpy.mockRestore();
      winAddSpy.mockRestore();
      winRemoveSpy.mockRestore();
      project.doc.destroy();
    }
  });
});
