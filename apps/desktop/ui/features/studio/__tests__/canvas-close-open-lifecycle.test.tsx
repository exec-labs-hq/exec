// Real provider, workspace owner, session admission, replica and bundled Host.
// Only typed native commands/event delivery are adapted through existing fixtures.
import { act, useEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { createUntitledChat } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { StudioWorkspaceProvider } from '../components/StudioWorkspaceProvider.js';
import type { CanvasTabCommands } from '../model/contracts.js';
import { useCanvasTabCommands } from '../runtime/useCanvasTabCommands.js';
import { useStudioSession } from '../runtime/useStudioSession.js';
import { useStudioWorkspace, type StudioWorkspaceOwner } from '../runtime/workspace-context.js';
import { createNativeHostFixture } from './support/native-host-port.js';
import { prepareProjects } from './support/restore-projects.js';
import './support/warm-session-replica.js';

const native = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), push: vi.fn(), list: vi.fn() }));
const events = vi.hoisted(() => new Map<string, Set<(payload: unknown) => void>>());
vi.mock('../../../platform/tauri/studio/projects.js', () => ({
  studioProjectOpen: native.open, studioProjectClose: native.close,
  studioProjectList: native.list, studioProjectCreate: vi.fn(), studioProjectEdit: vi.fn(),
  studioProjectResolveConflict: vi.fn(),
}));
vi.mock('../../../platform/tauri/studio/sync.js', () => ({
  studioSyncPush: native.push, studioUndo: vi.fn(), studioRedo: vi.fn(),
  studioViewportReport: vi.fn(async () => ({})), studioSelectionReport: vi.fn(async () => ({})),
}));
vi.mock('../../../platform/tauri/studio/fonts.js', () => ({ studioFontsList: vi.fn(), studioFontBytes: vi.fn() }));
vi.mock('../../../platform/tauri/events.js', () => ({
  on: async (name: string, callback: (payload: unknown) => void) => {
    const subscribers = events.get(name) ?? new Set();
    subscribers.add(callback);
    events.set(name, subscribers);
    return () => { subscribers.delete(callback); };
  },
}));

let root: Root;
let host: HTMLDivElement;
let owner: StudioWorkspaceOwner;
let commands: CanvasTabCommands;
let snapshot: ReturnType<typeof useStudioSession>;
let tabs: WorkspaceTabsState;
let queueTabs: (update: (state: WorkspaceTabsState) => WorkspaceTabsState) => void;
let mounts: number;
let unmounts: number;
const split = vi.fn();

function Pane({ tab }: { tab: CanvasWorkspaceTab }) {
  snapshot = useStudioSession(tab);
  useEffect(() => { mounts += 1; return () => { unmounts += 1; }; }, []);
  return null;
}
function Commands(props: Parameters<typeof useCanvasTabCommands>[0]) {
  owner = useStudioWorkspace();
  commands = useCanvasTabCommands(props);
  return null;
}
function App({ original }: { original: CanvasWorkspaceTab }) {
  const [state, setState] = useState<WorkspaceTabsState>(() => {
    const primary = createUntitledChat(original.threadId);
    return { tabs: [primary, original], activeId: primary.id };
  });
  const current = useRef(state);
  current.current = state;
  tabs = state;
  queueTabs = setState;
  const canvases = state.tabs.filter((tab): tab is CanvasWorkspaceTab => tab.kind === 'canvas');
  return <StudioWorkspaceProvider tabs={canvases} accountKey="account" lifetimeKey="account/thread-a" onTabChange={vi.fn()}>
    <Commands activeThreadId={original.threadId} workspaceTabsRef={current} setWorkspaceTabs={setState}
      setRouteDirect={vi.fn()} setWorkspaceRailVisibility={vi.fn()} setWorkspaceSplit={split}
      pinCanvas={vi.fn()} releaseCanvasPin={vi.fn()} onError={vi.fn()} />
    {canvases.map(tab => <Pane key={tab.id} tab={tab} />)}
  </StudioWorkspaceProvider>;
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  events.clear();
  mounts = 0;
  unmounts = 0;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const until = (assertion: () => void) => act(async () => { await vi.waitFor(assertion, { timeout: 4000 }); });

test('an explicit Open after real owner close readmits a fresh ready session when React keeps the pane mounted', async () => {
  const fixture = await createNativeHostFixture();
  const projects = await prepareProjects(fixture, ['a']);
  const original = projects.tab('a', 'thread-a');
  native.open.mockImplementation(args => projects.open(args));
  native.close.mockImplementation(args => projects.close(args));
  native.push.mockImplementation(args => projects.push(args));
  native.list.mockResolvedValue({ projects: [{ slug: original.slug, projectId: original.projectId,
    title: original.title, pages: [], updatedAt: null, missing: false }] });
  await act(async () => root.render(<App original={original} />));
  await until(() => expect(snapshot.view.state).toBe('ready'));
  const oldSession = owner.lookup(original)!;
  const oldEditor = snapshot.view.editor;
  expect(oldSession).not.toBeNull();
  expect(oldEditor).not.toBeNull();
  expect(native.open).toHaveBeenCalledOnce();

  const ownsClose = commands.captureCanvasTabClose(original.id);
  expect(ownsClose()).toBe(true);
  await act(async () => {
    expect(await owner.closeTab(original.id)).toBe(true);
    expect(owner.lookup(original)).toBeNull();
    queueTabs(state => ({ ...state, tabs: state.tabs.filter(tab => tab.id !== original.id) }));
    expect(await commands.openCanvasTab(original.slug, original.projectId)).toBe(original.id);
  });
  expect(ownsClose()).toBe(false);
  expect(tabs.tabs.find(tab => tab.id === original.id)).toBe(original);
  expect([mounts, unmounts]).toEqual([1, 0]);
  await until(() => {
    const fresh = owner.lookup(original);
    expect(fresh).not.toBeNull();
    expect(fresh).not.toBe(oldSession);
    expect(fresh?.isCurrent()).toBe(true);
    expect(snapshot.session).toBe(fresh);
    expect(snapshot.view.state).toBe('ready');
    expect(snapshot.view.editor).not.toBeNull();
    expect(snapshot.view.editor).not.toBe(oldEditor);
  });
  expect(native.open).toHaveBeenCalledTimes(2);
  expect(native.close).toHaveBeenCalledExactlyOnceWith({ project_id: original.projectId, client_id: oldSession.getSnapshot().clientId });
  expect(split).toHaveBeenLastCalledWith({ tabId: original.id, side: 'right', group: 'canvas' });
});
