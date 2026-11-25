import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { onToastDispatchedForTest } from '../../../../../components/toast.js';
import type { WorkspaceTab } from '../../../../../entities/workspace-tab/model/state.js';
import { useWorkspaceTabStripRenderer } from '../useWorkspaceTabStripRenderer.js';

const captured = vi.hoisted(() => ({
  getDetach: null as null | ((tab: WorkspaceTab) => (() => void) | undefined),
  browserDetach: vi.fn().mockResolvedValue(undefined),
  popOut: vi.fn(),
  detachTab: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../../../features/workspace/public.js', () => ({
  isGenericDetachable: (tab: WorkspaceTab) => !tab.detachedWindow && tab.kind !== 'canvas' && tab.kind !== 'browser',
  WorkspaceTabStrip: (props: { getDetach?: (tab: WorkspaceTab) => (() => void) | undefined }) => {
    captured.getDetach = props.getDetach ?? null;
    return null;
  },
}));
vi.mock('../../../../../features/orchestration/public.js', () => ({
  useRunForParent: () => null,
  useThreadRun: () => null,
  useWorkerForConversation: () => null,
  useWorkerParentLinks: () => new Map(),
  WorkerTabBadge: () => null,
  WorkerTabParentLink: () => null,
}));
vi.mock('../../../../../features/studio/public.js', () => ({
  usePendingCanvasTitles: () => new Map(),
}));
vi.mock('../../../../../platform/tauri/browser.js', () => ({
  browserDetach: captured.browserDetach,
}));

let host: HTMLDivElement;
let root: Root;

function Probe(): React.JSX.Element {
  const renderStrip = useWorkspaceTabStripRenderer({
    runExplicitThreadAction: async (_id: string, fn: () => void) => fn(),
    document: {
      closeWorkspaceTab: vi.fn(),
      renameWorkspaceTab: vi.fn(),
      popOutWorkspaceTab: captured.popOut,
      detachWorkspaceTab: captured.detachTab,
      documentAgent: { state: { run: null } },
    },
    conversation: { activateWorkspaceTab: vi.fn(), openSavedConversation: vi.fn() },
    terminal: { createTerminalTab: vi.fn(), createTerminalAgentTab: vi.fn() },
    workspace: {
      activeThread: { id: 'th' },
      activeThreadId: 'th',
      activeWorkspaceTab: null,
      setWorkspaceTabs: vi.fn(),
      workspaceTabsRef: { current: { tabs: [], activeId: '' } },
      setWorkspaceSplit: vi.fn(),
    },
    workspaceCommands: {
      createMarkdownTab: vi.fn(),
      createBrowserTab: vi.fn(),
      createCanvasTab: vi.fn(),
      createArtifactTab: vi.fn(),
      startNewHarnessChat: vi.fn(),
      openAgentSettings: vi.fn(),
      moveWorkspaceTabToSplit: vi.fn(),
    },
    root: { harnessConversationStates: {}, orchestrationRunsByThread: new Map() },
  } as never);
  return renderStrip([], 'chat-1');
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root.render(<Probe />));
});

afterEach(async () => act(async () => root.unmount()));

test('an off-screen browser tab detaches from the strip with its saved url, and hides detach once detached', () => {
  const browser = { id: 'b1', kind: 'browser', title: 'Docs', webviewLabel: 'browser-1', url: 'https://docs.test' } as WorkspaceTab;
  const detach = captured.getDetach!(browser);
  expect(detach).toBeTypeOf('function');
  detach!();
  expect(captured.browserDetach).toHaveBeenCalledWith('browser-1', 'https://docs.test');
  expect(captured.getDetach!({ ...browser, detached: true } as WorkspaceTab)).toBeUndefined();
});

test('a canvas tab offers detach only while it is not already in a separate window', () => {
  const canvas = { id: 'c1', kind: 'canvas', title: 'Design', projectId: 'p1', slug: 's', threadId: 'th', pageId: null } as WorkspaceTab;
  expect(captured.getDetach!(canvas)).toBeTypeOf('function');
  expect(captured.getDetach!({ ...canvas, detached: true } as WorkspaceTab)).toBeUndefined();
});

test('browser detach failure from tab strip dispatches error toast', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  captured.browserDetach.mockRejectedValueOnce(new Error('window creation failed'));
  const browser = { id: 'b1', kind: 'browser', title: 'Docs', webviewLabel: 'browser-1', url: 'https://docs.test' } as WorkspaceTab;
  await act(async () => {
    captured.getDetach!(browser)!();
  });
  off();
  expect(toasts).toContain("Couldn't move tab to a separate window. Try again.");
});
