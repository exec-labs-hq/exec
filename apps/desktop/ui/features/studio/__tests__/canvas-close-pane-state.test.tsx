// Regression: after native closed a canvas, its still-mounted pane showed "This canvas couldn't open" until the tab left.
// Real provider, workspace owner, session admission and bundled Host; only typed native commands are adapted.
import { act, useEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { createUntitledChat } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { CLOSING_COPY } from '../runtime/workspace-draft.js';
import { StudioWorkspaceProvider } from '../components/StudioWorkspaceProvider.js';
import type { CanvasTabCommands } from '../model/contracts.js';
import { useCanvasTabCommands } from '../runtime/useCanvasTabCommands.js';
import { useStudioSession } from '../runtime/useStudioSession.js';
import { useStudioWorkspace, type StudioWorkspaceOwner } from '../runtime/workspace-context.js';
import { createNativeHostFixture } from './support/native-host-port.js';
import { prepareProjects } from './support/restore-projects.js';

const native = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), push: vi.fn(), list: vi.fn(), discard: vi.fn() }));
const events = vi.hoisted(() => new Map<string, Set<(payload: unknown) => void>>());
vi.mock('../../../platform/tauri/studio/projects.js', () => ({
  studioProjectOpen: native.open, studioProjectClose: native.close,
  studioProjectList: native.list, studioProjectCreate: vi.fn(), studioProjectEdit: vi.fn(),
  studioProjectResolveConflict: vi.fn(),
  studioProjectDiscardDraft: native.discard, studioProjectPublishDraft: vi.fn(),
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
const seen: string[] = [];

function Pane({ tab }: { tab: CanvasWorkspaceTab }) {
  snapshot = useStudioSession(tab);
  const label = `${snapshot.view.state}|${snapshot.refusal}`;
  if (seen.at(-1) !== label) seen.push(label);
  useEffect(() => { mounts += 1; return () => { unmounts += 1; }; }, []);
  return null;
}
function Commands(props: Parameters<typeof useCanvasTabCommands>[0]) {
  owner = useStudioWorkspace();
  commands = useCanvasTabCommands(props);
  return null;
}
function App({ originals }: { originals: CanvasWorkspaceTab[] }) {
  const [state, setState] = useState<WorkspaceTabsState>(() => {
    const primary = createUntitledChat(originals[0]!.threadId);
    return { tabs: [primary, ...originals], activeId: primary.id };
  });
  const current = useRef(state);
  current.current = state;
  tabs = state;
  queueTabs = setState;
  const canvases = state.tabs.filter((tab): tab is CanvasWorkspaceTab => tab.kind === 'canvas');
  return <StudioWorkspaceProvider tabs={canvases} accountKey="account" lifetimeKey="account/thread-a" onTabChange={vi.fn()}>
    <Commands activeThreadId={originals[0]!.threadId} workspaceTabsRef={current} setWorkspaceTabs={setState}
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



async function mountOpen() {
  const fixture = await createNativeHostFixture();
  const projects = await prepareProjects(fixture, ['a']);
  const tab = projects.tab('a', 'thread-a');
  native.open.mockImplementation(args => projects.open(args));
  native.close.mockImplementation(args => projects.close(args));
  native.push.mockImplementation(args => projects.push(args));
  seen.length = 0;
  await act(async () => root.render(<App originals={[tab]} />));
  await until(() => expect(snapshot.view.state).toBe('ready'));
  return tab;
}

test('between the native close and the tab leaving, the pane says it is closing, never that it could not open', async () => {
  const tab = await mountOpen();
  await act(async () => { expect(await commands.closeCanvasTab(tab.id)).toBe(true); });
  expect(tabs.tabs.some(item => item.id === tab.id)).toBe(true);
  expect(snapshot.session).toBeNull();
  expect(snapshot.refusal).toBe(CLOSING_COPY);
  expect(owner.refusal(tab.projectId)).toBeNull(); // opening it again right away is never blocked
  expect(seen.some(label => label.includes('not available'))).toBe(false);
});

test('a popped-out canvas keeps its tab but is not marked closing, so it can come back', async () => {
  const tab = await mountOpen();
  await act(async () => { queueTabs(state => ({ ...state, tabs: state.tabs.map(item => item.id === tab.id ? { ...item, detached: true } : item) })); });
  await act(async () => { expect(await commands.closeCanvasTab(tab.id)).toBe(true); });
  expect(owner.isClosing(tab.projectId)).toBe(false);
});
