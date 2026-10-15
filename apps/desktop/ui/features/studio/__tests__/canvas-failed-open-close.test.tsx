// A canvas whose native open failed can still be closed, and an unsaved one discarded (regression: close tried to
// recover by re-opening, which can never succeed for a canvas that never opened, so it could not be closed at all).
// Real provider, workspace owner, session admission and bundled Host; only typed native commands are adapted.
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


const notRegistered = () => Object.assign(new Error('Open this canvas again to continue.'), { code: 'not_found' });
const openFails = (code: string) => () => Promise.reject(Object.assign(new Error(code), { code }));

const keepButton = () => [...document.querySelectorAll('button')].find(button => button.textContent === 'Keep as draft') ?? null;

async function mountFailedOpen(draft: boolean, failOpen: () => Promise<never>) {
  const fixture = await createNativeHostFixture();
  const projects = await prepareProjects(fixture, ['a']);
  const tab = draft ? { ...projects.tab('a', 'thread-a'), draft: true as const } : projects.tab('a', 'thread-a');
  native.open.mockImplementation(failOpen);
  native.close.mockRejectedValue(notRegistered()); // native holds no client for a project that never opened
  native.push.mockImplementation(args => projects.push(args));
  native.discard.mockResolvedValue({});
  await act(async () => root.render(<App originals={[tab]} />));
  await until(() => expect(snapshot.view.state).toBe('failed'));
  return tab;
}

test.each(['not_found', 'unavailable'])('an unsaved canvas whose open failed (%s) can be kept as a draft and closed', async (code) => {
  const tab = await mountFailedOpen(true, openFails(code));
  let outcome = '';
  await act(async () => {
    const asked = commands.closeCanvasDraft(tab.id);
    await vi.waitFor(() => expect(keepButton()).not.toBeNull());
    keepButton()!.click(); // the real dialog, answered the way a person answers it
    outcome = await asked;
  });
  expect(outcome).toBe('closed');
  expect(native.discard).not.toHaveBeenCalled(); // Keep as draft never removes the folder
});

test('a saved canvas whose open failed can be closed', async () => {
  const tab = await mountFailedOpen(false, openFails('unavailable'));
  await act(async () => { expect(await commands.closeCanvasTab(tab.id)).toBe(true); });
  expect(owner.lookup(tab)).toBeNull();
});

test('a close native refuses for any other reason still fails, so a client native may still hold is not forgotten', async () => {
  const tab = await mountFailedOpen(false, openFails('unavailable'));
  native.close.mockRejectedValue(Object.assign(new Error('busy'), { code: 'unavailable' }));
  await act(async () => { await commands.closeCanvasTab(tab.id); });
  expect(owner.lookup(tab)).not.toBeNull();
});
