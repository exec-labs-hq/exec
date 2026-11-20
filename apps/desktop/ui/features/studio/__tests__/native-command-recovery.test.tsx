// Private actual-feature proof; production integration remains blocked on S6.
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { createNativeHostFixture } from './support/native-host-port.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { StudioWorkspaceProvider } from '../components/StudioWorkspaceProvider.js';
import { useStudioProject } from '../runtime/useStudioProject.js';
import { useCanvasTabCommands } from '../runtime/useCanvasTabCommands.js';
import type { CanvasTabCommands } from '../model/contracts.js';
import type { StudioProjectView } from '../model/project-view.js';
import './support/warm-session-replica.js';

const native = vi.hoisted(() => ({
  open: vi.fn(), close: vi.fn(), edit: vi.fn(), create: vi.fn(), list: vi.fn(),
  push: vi.fn(), undo: vi.fn(), redo: vi.fn(), viewport: vi.fn(), selection: vi.fn(),
}));
const events = vi.hoisted(() => new Map<string, Set<(payload: unknown) => void>>());
vi.mock('../../../platform/tauri/studio/projects.js', () => ({
  studioProjectOpen: native.open, studioProjectClose: native.close,
  studioProjectEdit: native.edit, studioProjectCreate: native.create,
  studioProjectList: native.list, studioProjectResolveConflict: vi.fn(),
}));
vi.mock('../../../platform/tauri/studio/sync.js', () => ({
  studioSyncPush: native.push, studioUndo: native.undo, studioRedo: native.redo,
  studioViewportReport: native.viewport, studioSelectionReport: native.selection,
}));
vi.mock('../../../platform/tauri/events.js', () => ({
  on: async (name: string, callback: (payload: unknown) => void) => {
    const callbacks = events.get(name) ?? new Set();
    callbacks.add(callback); events.set(name, callbacks);
    return () => { callbacks.delete(callback); };
  },
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let view: StudioProjectView;
let commands: CanvasTabCommands;
let tab: CanvasWorkspaceTab;
const changed = vi.fn();
const failures = vi.fn();
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(yes => { resolve = yes; });
  return { promise, resolve };
}
function emit(name: string, payload: unknown) {
  for (const listener of [...(events.get(name) ?? [])]) listener(payload);
}
function Probe() {
  view = useStudioProject(tab);
  const workspaceTabsRef = useRef({ tabs: [tab], activeId: tab.id });
  commands = useCanvasTabCommands({
    activeThreadId: tab.threadId, workspaceTabsRef,
    setWorkspaceTabs: vi.fn(), setWorkspaceSplit: vi.fn(),
    setWorkspaceRailVisibility: vi.fn(), setRouteDirect: vi.fn(),
    pinCanvas: vi.fn(), releaseCanvasPin: vi.fn(), onError: failures,
  });
  return null;
}
async function until(assertion: () => void) {
  await act(async () => { await vi.waitFor(assertion); });
}
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove(); root = null; container = null;
  events.clear(); vi.clearAllMocks();
});

test.each(['delayed-success', 'uncertain-after-commit'] as const)(
  'recovery waits for one old native %s and opens its committed result without replay', async outcome => {
    const host = await createNativeHostFixture(); // real bundled Host child over JSON
    tab = {
      id: 'canvas-tab', kind: 'canvas', projectId: host.projectId,
      threadId: 'repository-thread', slug: 'canvas', title: 'Canvas', pageId: null,
    };
    native.open.mockImplementation((args: { client_id: string; state_vector?: string }) =>
      host.open(args.client_id, args.state_vector));
    native.close.mockResolvedValue({});
    native.viewport.mockResolvedValue({}); native.selection.mockResolvedValue({});
    native.push.mockImplementation((args: { client_id: string; update: string; origin: unknown }) =>
      host.call('sync.push', { clientId: args.client_id, update: args.update,
        origin: { actor: 'person:test', label: 'Edit' } }));
    native.undo.mockImplementation((args: { client_id: string; state_vector?: string }) =>
      host.call('undo.person', { clientId: args.client_id, stateVector: args.state_vector }));
    const execution = deferred(), committed = deferred(), delivery = deferred();
    native.edit.mockImplementation(async (args: { client_id: string; edit: unknown; state_vector?: string }) => {
      await execution.promise;
      const result = await host.call('project.edit', {
        clientId: args.client_id, edit: args.edit, stateVector: args.state_vector,
      });
      committed.resolve();
      await delivery.promise;
      if (outcome === 'uncertain-after-commit') throw new Error('Finite response unavailable');
      return result;
    });
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div'); document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(
      <StudioWorkspaceProvider tabs={[tab]} accountKey="account" lifetimeKey="account/thread" onTabChange={changed}>
        <Probe />
      </StudioWorkspaceProvider>,
    ));
    await until(() => expect(view.state).toBe('ready'));
    let edit!: Promise<unknown>;
    await act(async () => { edit = commands.renameCanvasTab(tab.id, 'Late native title').catch((error: unknown) => error); });
    await until(() => expect(native.edit).toHaveBeenCalledOnce());
    const retiredHistory = [...(events.get('studio://history') ?? [])];
    await act(async () => emit('studio://host', { state: 'failed' }));
    let recovery!: Promise<void>;
    await act(async () => { recovery = view.retry(); });
    expect(native.open).toHaveBeenCalledOnce();
    await act(async () => execution.resolve());
    await committed.promise;
    expect(await host.readTitle()).toBe('Late native title');
    // Even a committed operation's delayed finite reply must settle before open.
    expect(native.open).toHaveBeenCalledOnce();
    await act(async () => {
      for (const listener of retiredHistory) listener({
        projectId: host.projectId, clientId: view.clientId,
        history: { revision: 900, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
      });
      delivery.resolve();
    });
    expect(await edit).toBeInstanceOf(Error);
    await Promise.allSettled([edit, recovery]);
    await until(() => expect(view.state).toBe('ready'));
    expect(native.open).toHaveBeenCalledTimes(2);
    expect(native.edit).toHaveBeenCalledOnce();
    expect(view.project!.meta.get('title')).toBe('Late native title');
    expect(view.history).toEqual(await host.readHistory(view.clientId));
    expect(view.history.revision).toBeLessThan(900);
    expect(failures).not.toHaveBeenCalled();
    expect(changed).toHaveBeenCalledExactlyOnceWith({ tabId: tab.id, title: 'Late native title' });
    await act(async () => { view.editor!.undo.undo(); });
    await until(() => expect(view.project!.meta.get('title')).toBe('Canvas'));
    expect(changed).toHaveBeenLastCalledWith({ tabId: tab.id, title: 'Canvas' });
    expect(view.history.canUndo).toBe(false);
    expect(view.history.canRedo).toBe(true);
    expect(native.undo).toHaveBeenCalledOnce();
  },
);
