import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { PreviewWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { CanvasPreviewPort } from '../../model/contracts.js';
import DockShell from '../components/DockShell.js';
import PreviewTab from '../components/PreviewTab.js';
import { clearTimelineDockMemory } from '../model/timeline-state.js';
import { chooseTimelineOption } from './timeline-options-helpers.js';
import { SL08_PROJECT_A, createSeededTimelineProject } from './timeline-sl08-fixtures.js';

const native = vi.hoisted(() => ({
  broadcast: vi.fn(async () => {}),
  emitTo: vi.fn(async () => {}),
  projectOpen: vi.fn(),
  projectClose: vi.fn(async () => ({})),
  lease: vi.fn(async () => ({ token: 'f'.repeat(64), expiresInMs: 60_000 })),
  deriveStatus: vi.fn(async () => ({})),
  listeners: new Map<string, Set<(payload: unknown) => void>>(),
}));

vi.mock('../../../../platform/tauri/studio/popout.js', () => ({
  studioPopoutOpen: vi.fn(async () => {}),
  studioPopoutRequestReturn: vi.fn(async () => {}),
  studioPopoutReturn: vi.fn(async () => {}),
  studioPopoutReportTabChange: vi.fn(async () => {}),
  studioPopoutEmitPlayhead: native.emitTo,
  studioPlayheadBroadcast: native.broadcast,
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
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, cb: (payload: unknown) => void) => {
    const bucket = native.listeners.get(name) ?? new Set();
    native.listeners.set(name, bucket);
    bucket.add(cb);
    return () => { bucket.delete(cb); };
  }),
}));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const emitEvent = (name: string, payload: unknown) => { for (const cb of [...(native.listeners.get(name) ?? [])]) cb(payload); };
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
  native.listeners.clear();
  clearTimelineDockMemory();
  vi.clearAllMocks();
});

function port(extra: Partial<CanvasPreviewPort> = {}): CanvasPreviewPort {
  return { open: false, windowKey: null, onOpen: vi.fn(), onReturn: vi.fn(), ...extra };
}
async function mountDock(preview?: CanvasPreviewPort) {
  const project = createSeededTimelineProject(SL08_PROJECT_A, 'Cut');
  await act(async () => root!.render(
    <DockShell projectId={SL08_PROJECT_A} clientId="c1" project={project} height={240} preview={preview}
      onHeightChange={() => {}} />,
  ));
  return host!;
}
const menuLabels = () => [...document.querySelectorAll('[role="menu"][aria-label="Timeline options"] [role^="menuitem"]')].map((i) => i.textContent?.trim());

describe('the dock and the preview tab', () => {
  it('offers to open the preview in a tab only when the owner has a tab strip', async () => {
    const el = await mountDock();
    await act(async () => el.querySelector<HTMLButtonElement>('button[aria-label="Timeline options"]')!.click());
    expect(menuLabels()).not.toContain('Open preview in tab');

    await act(async () => root!.unmount());
    root = createRoot(host!);
    const preview = port();
    await mountDock(preview);
    await chooseTimelineOption(host!, 'Open preview in tab');
    expect(preview.onOpen).toHaveBeenCalledTimes(1);
  });

  it('yields its inline player while the preview tab sits in the workspace so decoders never double, and syncs by broadcast without ping-pong', async () => {
    const preview = port({ open: true });
    const el = await mountDock(preview);
    expect(el.querySelector('hyperframes-player')).toBeNull();
    expect(el.querySelector('[data-testid="timeline-player-popped-out"]')!.textContent).toContain('Playing in preview tab');
    await chooseTimelineOption(el, 'Mute preview');
    expect(native.broadcast).toHaveBeenCalledWith(expect.objectContaining({ projectId: SL08_PROJECT_A, muted: true, source: 'console' }));
    expect(native.emitTo).not.toHaveBeenCalled();

    native.broadcast.mockClear();
    await act(async () => emitEvent('studio://player-playhead', { projectId: SL08_PROJECT_A, frame: 45, playing: true, source: 'popout' }));
    expect(native.broadcast).not.toHaveBeenCalled();
    await act(async () => emitEvent('studio://player-playhead', { projectId: SL08_PROJECT_A, frame: 0, playing: false, source: 'popout', request: true }));
    expect(native.broadcast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ frame: 45, playing: true, source: 'console' }));
  });

  it('tells a viewer that just opened where the playhead is, and never mistakes the request for a seek', async () => {
    await mountDock(port({ open: true }));
    await act(async () => emitEvent('studio://player-playhead', { projectId: SL08_PROJECT_A, frame: 60, playing: false, source: 'popout' }));
    native.broadcast.mockClear();
    await act(async () => emitEvent('studio://player-playhead', { projectId: SL08_PROJECT_A, frame: 0, playing: false, source: 'popout', request: true }));
    expect(native.broadcast).toHaveBeenCalledWith(expect.objectContaining({ frame: 60, playing: false, source: 'console' }));
    expect(host!.querySelector('[data-testid="timeline-time-readout"]')!.textContent).toContain('00:02:00 /');
  });

  it('yields its player while the preview is in its own window, and brings it back from the menu or the card', async () => {
    const preview = port({ open: true, windowKey: 'tab-0123456789ab' });
    const el = await mountDock(preview);
    expect(el.querySelector('hyperframes-player')).toBeNull();
    expect(el.querySelector('[data-testid="timeline-player-popped-out"]')).not.toBeNull();

    await act(async () => el.querySelector<HTMLButtonElement>('[data-testid="timeline-player-popped-out"] button')!.click());
    expect(preview.onReturn).toHaveBeenCalledTimes(1);

    await act(async () => el.querySelector<HTMLButtonElement>('button[aria-label="Timeline options"]')!.click());
    expect(menuLabels()).toContain('Return player to dock');
    expect(menuLabels()).not.toContain('Open preview in tab');
    await chooseTimelineOption(el, 'Return player to dock');
    expect(preview.onReturn).toHaveBeenCalledTimes(2);
  });
});

describe('PreviewTab', () => {
  const tab: PreviewWorkspaceTab = { id: 'preview:1', kind: 'preview', title: 'Cut preview', projectId: SL08_PROJECT_A, slug: 'cut', threadId: 'th_1' };

  it('plays a read-only copy of the canvas, asks the editor for the playhead, and closes its copy on unmount', async () => {
    const source = createSeededTimelineProject(SL08_PROJECT_A, 'Cut');
    native.projectOpen.mockResolvedValue({ projectId: SL08_PROJECT_A, title: 'Cut', update: Buffer.from(Y.encodeStateAsUpdate(source.doc)).toString('base64'), history: { canUndo: false, canRedo: false }, conflict: null });

    await act(async () => root!.render(<PreviewTab tab={tab} />));
    expect(native.projectOpen).toHaveBeenCalledWith(expect.objectContaining({ thread_id: 'th_1', slug: 'cut' }));
    expect(host!.querySelector('[data-testid="timeline-preview-tab"] hyperframes-player')).not.toBeNull();
    expect(native.emitTo).toHaveBeenCalledWith('console', expect.objectContaining({ request: true, source: 'popout', projectId: SL08_PROJECT_A }));
    expect(native.listeners.get('studio://popout-close-requested')?.size ?? 0).toBe(0);

    await act(async () => emitEvent('studio://player-playhead', { projectId: SL08_PROJECT_A, frame: 60, playing: false, source: 'console' }));
    expect(host!.querySelector('footer')!.textContent).toContain('00:02:00');

    await act(async () => root!.unmount());
    root = undefined;
    expect(native.projectClose).toHaveBeenCalledWith(expect.objectContaining({ project_id: SL08_PROJECT_A }));
    expect(native.listeners.get('studio://player-playhead')?.size ?? 0).toBe(0);
  });

  it('never echoes playhead events back to console on remote sync and pauses when hidden', async () => {
    const source = createSeededTimelineProject(SL08_PROJECT_A, 'Cut');
    native.projectOpen.mockResolvedValue({ projectId: SL08_PROJECT_A, title: 'Cut', update: Buffer.from(Y.encodeStateAsUpdate(source.doc)).toString('base64'), history: { canUndo: false, canRedo: false }, conflict: null });

    await act(async () => root!.render(<PreviewTab tab={tab} isVisible={true} />));
    native.emitTo.mockClear();
    await act(async () => emitEvent('studio://player-playhead', { projectId: SL08_PROJECT_A, frame: 30, playing: true, source: 'console' }));
    expect(native.emitTo).not.toHaveBeenCalled();
    expect(host!.querySelector('button[aria-label="Pause"]')).not.toBeNull();

    await act(async () => root!.render(<PreviewTab tab={tab} isVisible={false} />));
    expect(host!.querySelector('button[aria-label="Play"]')).not.toBeNull();
  });

  it('says so when the canvas cannot be loaded', async () => {
    native.projectOpen.mockRejectedValue(new Error('gone'));
    await act(async () => root!.render(<PreviewTab tab={tab} />));
    expect(host!.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.querySelector('[role="alert"]')!.textContent).toBe('Preview could not be loaded.');
    expect(host!.textContent).toContain('Preview unavailable.');
  });
});
