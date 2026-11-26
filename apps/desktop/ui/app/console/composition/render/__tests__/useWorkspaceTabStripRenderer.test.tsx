import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { onToastDispatchedForTest } from '../../../../../components/toast.js';
import type { WorkspaceTab } from '../../../../../entities/workspace-tab/model/state.js';
import { FilesPanelToggle } from '../../../shell/TabStripToggles.js';
import { useWorkspaceTabStripRenderer } from '../useWorkspaceTabStripRenderer.js';

const captured = vi.hoisted(() => ({
  getDetach: null as null | ((tab: WorkspaceTab) => (() => void) | undefined),
  browserDetach: vi.fn().mockResolvedValue(undefined),
  popOut: vi.fn(),
  detachTab: vi.fn().mockResolvedValue(undefined),
  props: null as null | { leading?: boolean; renderEndControl?: () => React.ReactNode; onImportMotion?: () => void },
  motionImportStart: vi.fn(),
  motionImportCancel: vi.fn(),
  dialogProps: null as null | { onUseGuideAsReference?: (guide: unknown, brief: string) => void },
  postDraft: vi.fn(),
  focusRequest: vi.fn(),
  edge: 'both' as 'left' | 'right' | 'both',
  showRight: false,
  canShowRight: true,
  showSidePanel: vi.fn(),
}));

vi.mock('../../../../../features/workspace/public.js', () => ({
  isGenericDetachable: (tab: WorkspaceTab) => !tab.detachedWindow && tab.kind !== 'canvas' && tab.kind !== 'browser',
  WorkspaceTabStrip: (props: { getDetach?: (tab: WorkspaceTab) => (() => void) | undefined }) => {
    captured.getDetach = props.getDetach ?? null;
    captured.props = props as never;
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
  useMotionImport: () => ({
    phase: 'idle', busy: false, review: null, guide: null, error: null,
    start: captured.motionImportStart, confirmImport: vi.fn(), cancel: captured.motionImportCancel,
    dismissGuide: vi.fn(), dismissError: vi.fn(),
  }),
  MotionImportDialogs: (props: never) => { captured.dialogProps = props; return null; },
}));
vi.mock('../../../../../platform/tauri/browser.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../../platform/tauri/browser.js')>(),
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
    conversation: {
      activateWorkspaceTab: vi.fn(), openSavedConversation: vi.fn(), draftContextId: 'draft-ctx',
      postComposerDraftRequest: captured.postDraft, setWorkspaceComposerFocusRequest: captured.focusRequest,
    },
    terminal: { createTerminalTab: vi.fn(), createTerminalAgentTab: vi.fn() },
    workspace: {
      showRight: captured.showRight,
      canShowRight: captured.canShowRight,
      rightPanel: captured.showRight,
      showSidePanel: captured.showSidePanel,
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
  return renderStrip([], 'chat-1', true, undefined, captured.edge);
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  captured.edge = 'both';
  captured.showRight = false;
  captured.canShowRight = true;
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

async function renderEdge(edge: 'left' | 'right' | 'both'): Promise<void> {
  captured.edge = edge;
  await act(async () => root.render(<Probe />));
}

async function endControlLabels(): Promise<string[]> {
  const mount = document.createElement('div');
  const endRoot = createRoot(mount);
  await act(async () => endRoot.render(<>{captured.props!.renderEndControl!()}</>));
  const labels = [...mount.querySelectorAll('button')].map((button) => button.getAttribute('aria-label') ?? '');
  await act(async () => endRoot.unmount());
  return labels;
}

test('the strip on the left window edge clears the traffic lights and carries no rail toggles', async () => {
  await renderEdge('left');
  expect(captured.props?.leading).toBe(true);
  expect(captured.props?.renderEndControl).toBeUndefined();
});

test('the strip on the right window edge carries the files toggle while the panel is closed', async () => {
  await renderEdge('right');
  expect(captured.props?.leading).toBe(false);
  expect(await endControlLabels()).toEqual(['Toggle files panel']);
});

test('while the right panel is open its header owns the toggle, so the strip has no end control', async () => {
  captured.showRight = true;
  await renderEdge('right');
  expect(captured.props?.renderEndControl).toBeUndefined();
});

test('the strip toggle opens the right panel', async () => {
  await renderEdge('right');
  const mount = document.createElement('div');
  const endRoot = createRoot(mount);
  await act(async () => endRoot.render(<>{captured.props!.renderEndControl!()}</>));
  await act(async () => mount.querySelector<HTMLButtonElement>('button[aria-label="Toggle files panel"]')!.click());
  await act(async () => endRoot.unmount());
  expect(captured.showSidePanel).toHaveBeenCalledWith('right', true);
});

test('omits the strip files toggle when the viewport cannot show the right rail (<980px)', async () => {
  captured.canShowRight = false;
  await renderEdge('right');
  expect(captured.props?.renderEndControl).toBeUndefined();
});

test('activating a focused FilesPanelToggle hands focus to the newly mounted counterpart toggle on the next frame', async () => {
  let frames: FrameRequestCallback[] = [];
  const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    frames.push(cb);
    return frames.length;
  });
  try {
    const stage = document.createElement('div');
    document.body.append(stage);
    const stageRoot = createRoot(stage);
    function ToggleHarness({ open }: { open: boolean }): React.JSX.Element {
      return open ? (
        <aside>
          <FilesPanelToggle open onToggle={() => {}} />
        </aside>
      ) : (
        <div>
          <FilesPanelToggle open={false} onToggle={() => { void stageRoot.render(<ToggleHarness open />); }} />
        </div>
      );
    }
    await act(async () => stageRoot.render(<ToggleHarness open={false} />));
    const stripButton = stage.querySelector<HTMLButtonElement>('button[aria-label="Toggle files panel"]')!;
    stripButton.focus();
    expect(document.activeElement).toBe(stripButton);

    await act(async () => {
      stripButton.click();
      await Promise.resolve();
    });
    await act(async () => {
      const pending = frames;
      frames = [];
      pending.forEach((cb) => cb(0));
    });
    const headerButton = stage.querySelector<HTMLButtonElement>('aside button[aria-label="Toggle files panel"]')!;
    expect(headerButton).not.toBeNull();
    expect(document.activeElement).toBe(headerButton);

    await act(async () => stageRoot.unmount());
    stage.remove();
  } finally {
    rafSpy.mockRestore();
  }
});

test('passes onImportMotion to the primary workspace tab strip and triggers the shared import flow', () => {
  expect(captured.props?.onImportMotion).toBeTypeOf('function');
  captured.props?.onImportMotion?.();
  expect(captured.motionImportStart).toHaveBeenCalledTimes(1);
});

test('the workspace guide hands its brief to the active composer draft', () => {
  captured.dialogProps?.onUseGuideAsReference?.({}, 'Reference brief');
  expect(captured.postDraft).toHaveBeenCalledWith({ targetTabId: 'draft-ctx', text: 'Reference brief', replace: true });
  expect(captured.focusRequest).toHaveBeenCalledTimes(1);
});
