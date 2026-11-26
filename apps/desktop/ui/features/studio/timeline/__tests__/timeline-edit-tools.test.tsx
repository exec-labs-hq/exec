import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createProjectDoc } from '@exec-studio/sync';
import DockShell from '../components/DockShell.js';
import { chooseAddItem } from './timeline-options-helpers.js';
import { clearTimelineDockMemory } from '../model/timeline-state.js';

const ipc = vi.hoisted(() => ({
  edit: vi.fn(async () => ({ applied: 1, created: [], changed: [], durationF: 180, warnings: [] })),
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
let root: Root | undefined;
let container: HTMLDivElement | undefined;

function seed(project: ReturnType<typeof createProjectDoc>): void {
  project.doc.transact(() => {
    const tl = project.doc.getMap('timeline');
    tl.set('settings', new Y.Map<unknown>([['width', 1920], ['height', 1080], ['fps', 30]]));
    const order = new Y.Array<string>();
    order.insert(0, ['m1']);
    tl.set('trackOrder', order);
    const tracks = new Y.Map<Y.Map<unknown>>();
    tracks.set('m1', new Y.Map<unknown>([['kind', 'motion'], ['name', 'Motion'], ['muted', false], ['locked', false], ['gainDb', 0]]));
    tl.set('tracks', tracks);
    const clips = new Y.Map<Y.Map<unknown>>();
    clips.set('c1', new Y.Map<unknown>([
      ['type', 'motion'], ['track', 'm1'], ['start', 0], ['dur', 90], ['name', 'Title card'], ['blockId', null],
      ['source', JSON.stringify({ hash: 'a'.repeat(40), ext: 'html' })], ['revision', 1], ['params', '{}'], ['paramDefs', '[]'], ['assets', '{}'], ['scope', 'overlay'],
    ]));
    tl.set('clips', clips);
  });
}

async function mount(extra: { onCompose?: (prompt: string) => void } = {}): Promise<HTMLDivElement> {
  const project = createProjectDoc({ id: PROJECT_ID, title: 'Tools' });
  seed(project);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<DockShell projectId={PROJECT_ID} clientId="client-1" project={project} mode="expanded" modeLocked editorMediaAccess="write" onCompose={extra.onCompose} />);
  });
  return container;
}
const byLabel = (label: string) => container!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const click = (el: HTMLElement) => act(async () => el.click());

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  clearTimelineDockMemory();
  vi.clearAllMocks();
});

describe('the expanded editor shows its tools in plain sight', () => {
  it('Delete and Duplicate wait for a selection, then send the same ops as the keyboard', async () => {
    await mount();
    expect(byLabel('Delete').disabled).toBe(true);
    expect(byLabel('Duplicate').disabled).toBe(true);
    await click(container!.querySelector<HTMLElement>('[data-clip-id="c1"]')!);
    await click(byLabel('Duplicate'));
    expect(ipc.edit).toHaveBeenLastCalledWith({ project_id: PROJECT_ID, client_id: 'client-1', ops: [{ op: 'duplicate', id: 'c1', start: 90 }] });
    await click(byLabel('Delete'));
    expect(ipc.edit).toHaveBeenLastCalledWith({ project_id: PROJECT_ID, client_id: 'client-1', ops: [{ op: 'remove', id: 'c1' }] });
    expect(byLabel('Delete').disabled).toBe(true);
  });

  it('Delete ripples only when Ripple is on, or with Shift+Delete', async () => {
    await mount();
    const clip = () => container!.querySelector<HTMLElement>('[data-clip-id="c1"]')!;
    await click(byLabel('Ripple'));
    await click(clip());
    await click(byLabel('Delete'));
    expect(ipc.edit).toHaveBeenLastCalledWith({ project_id: PROJECT_ID, client_id: 'client-1', ops: [{ op: 'remove', id: 'c1', ripple: true }] });
    await click(byLabel('Ripple'));
    await click(clip());
    await act(async () => { clip().dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', shiftKey: true, bubbles: true })); });
    expect(ipc.edit).toHaveBeenLastCalledWith({ project_id: PROJECT_ID, client_id: 'client-1', ops: [{ op: 'remove', id: 'c1', ripple: true }] });
  });

  it('Snap and Ripple toggles reflect and flip their state', async () => {
    await mount();
    expect(byLabel('Snap').getAttribute('aria-pressed')).toBe('true');
    expect(byLabel('Ripple').getAttribute('aria-pressed')).toBe('false');
    await click(byLabel('Snap'));
    await click(byLabel('Ripple'));
    expect(byLabel('Snap').getAttribute('aria-pressed')).toBe('false');
    expect(byLabel('Ripple').getAttribute('aria-pressed')).toBe('true');
  });

  it('opens Media by default, switches to Motion, and keeps the Layers list usable', async () => {
    const editor = await mount();
    expect(byLabel('Media').getAttribute('aria-pressed')).toBe('true');
    expect(editor.querySelector('[data-testid="timeline-assets-tray"]')).not.toBeNull();
    await chooseAddItem(editor, 'Motion');
    expect(byLabel('Motion').getAttribute('aria-pressed')).toBe('true');
    expect(byLabel('Media').getAttribute('aria-pressed')).toBe('false');
    await click(byLabel('Media'));
    expect(byLabel('Media').getAttribute('aria-pressed')).toBe('true');
    expect(byLabel('Motion').getAttribute('aria-pressed')).toBe('false');
    await click(byLabel('Media'));
    expect(container!.querySelector('[data-testid="timeline-assets-tray"]')).toBeNull();
    await click(container!.querySelector<HTMLElement>('[data-clip-id="c1"]')!);
    await click([...container!.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === 'Layers')!);
    await click(container!.querySelector<HTMLElement>('ul[aria-label="Layers"] button')!);
    expect(container!.querySelector('[data-clip-id="c1"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('Ask agent on the preview starts a prompt at the playhead time', async () => {
    const onCompose = vi.fn();
    await mount({ onCompose });
    await click(container!.querySelector<HTMLElement>('[data-testid="timeline-preview-actions"] button')!);
    expect(onCompose).toHaveBeenCalledExactlyOnceWith('At 00:00:00 in the video: ');
  });
});
