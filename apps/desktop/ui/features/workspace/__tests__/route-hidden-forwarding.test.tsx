// Actual adapter and root renderer. Replace child features only to observe the
// existing cross-feature props; both split panes use this same root callback.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CanvasViewProps } from '../../studio/public.js';
import type { WorkspaceTabContentAdapterProps } from '../components/WorkspaceTabContentAdapter.js';
import { WorkspaceTabContentAdapter } from '../components/WorkspaceTabContentAdapter.js';
import { useWorkspaceTabContentRenderer } from '../../../app/console/composition/render/useWorkspaceTabContentRenderer.js';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';

const children = vi.hoisted(() => ({ canvas: vi.fn(), preview: vi.fn(), terminal: vi.fn() }));
vi.mock('../../studio/canvas-view-public.js', () => ({ CanvasView: (props: unknown) => { children.canvas(props); return null; } }));
vi.mock('../../studio/timeline/preview-tab-public.js', () => ({ PreviewTab: (props: unknown) => { children.preview(props); return null; } }));
vi.mock('../../terminal/public.js', () => ({ TerminalView: (props: unknown) => { children.terminal(props); return null; } }));
vi.mock('../../conversations/public.js', async () => ({
  TurnArtifactsProvider: (await import('../../conversations/transcript/runtime/turn-artifacts-context.js')).TurnArtifactsProvider,
  TurnResourcesProvider: (await import('../../conversations/transcript/runtime/turn-resources-context.js')).TurnResourcesProvider,
  useForkContinuation: () => ({ forkToManaged: vi.fn(), forkToTerminal: vi.fn() }),
  surfaceBottomInset: (await import('../../conversations/transcript/model/composer-clearance.js')).surfaceBottomInset,
}));
vi.mock('../../conversations/transcript/public.js', async () => ({
  HarnessThreadView: () => null,
  ConversationWelcome: (await import('../../conversations/transcript/components/ConversationWelcome.js')).ConversationWelcome,
}));
vi.mock('../documents/large-file/public.js', () => ({ LargeFileView: () => null }));
vi.mock('../documents/markdown/public.js', () => ({ MarkdownDocumentView: () => null }));
vi.mock('../documents/code/public.js', () => ({ CodeEditor: () => null }));
vi.mock('../documents/output/public.js', () => ({ OutputView: () => null }));
vi.mock('../documents/reader/public.js', () => ({ DocumentView: () => null }));
vi.mock('../diffs/public.js', () => ({ DiffView: () => null }));
vi.mock('../browser/public.js', () => ({ BrowserView: () => null }));
vi.mock('../computer/public.js', () => ({ ComputerView: () => null }));

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
function props(): WorkspaceTabContentAdapterProps {
  return {
    tab: { id: 'canvas', kind: 'canvas', threadId: 'thread', projectId: 'cp_canvas', slug: 'canvas', title: 'Canvas', pageId: null },
    bottomInset: 0, worktreePath: null, snapshots: {}, resumeState: undefined,
    agentOwnedDocumentId: null, onReconnect: vi.fn(), onStartNewChat: vi.fn(),
    onOpenOutput: vi.fn(), onConversationStateChange: vi.fn(),
    onViewChanges: vi.fn(), onReviewChanges: vi.fn(), onMarkdownChange: vi.fn(),
    onMarkdownSave: vi.fn(), onEditDiagnosticsChange: vi.fn(), onEditChange: vi.fn(),
    onEditSave: vi.fn(), onDiffModeChange: vi.fn(), onDiffChange: vi.fn(), onDiffSave: vi.fn(),
    onCloseTerminal: vi.fn(), onNavigate: vi.fn(),
    onActivateCanvas: vi.fn(), onCloseCanvas: vi.fn(), onIsCanvasFocused: vi.fn(() => true),
  };
}
test('adapter defaults to visible, forwards route hiding and refuses focused hidden Canvas', async () => {
  const original = props();
  await act(async () => root.render(<WorkspaceTabContentAdapter {...original} />));
  let canvas = children.canvas.mock.lastCall![0] as CanvasViewProps;
  expect(canvas.isVisible).toBe(true);
  expect(canvas.isFocused()).toBe(true);
  (original.onIsCanvasFocused as ReturnType<typeof vi.fn>).mockClear();
  await act(async () => root.render(<WorkspaceTabContentAdapter {...original} isVisible={false} />));
  canvas = children.canvas.mock.lastCall![0] as CanvasViewProps;
  expect(canvas.isVisible).toBe(false);
  expect(canvas.isFocused()).toBe(false);
  expect(original.onIsCanvasFocused).not.toHaveBeenCalled();
  expect(canvas.tab).toBe(original.tab);
  expect(canvas.onClose).toBe(original.onCloseCanvas);
  await act(async () => root.render(<WorkspaceTabContentAdapter {...original} isVisible />));
  expect((children.canvas.mock.lastCall![0] as CanvasViewProps).isFocused()).toBe(true);
});

test('a hidden ordinary terminal retains its unchanged callback and receives no Canvas visibility port', async () => {
  const original = props();
  const terminal = { id: 'terminal', kind: 'terminal', threadId: 'thread', title: 'Terminal', slotId: 'slot', cwd: '/private/tmp' } as WorkspaceTab;
  await act(async () => root.render(<WorkspaceTabContentAdapter {...original} tab={terminal} isVisible={false} />));
  const child = children.terminal.mock.lastCall![0] as { onClose(): void; isVisible?: boolean };
  expect(child.isVisible).toBeUndefined();
  child.onClose();
  expect(original.onCloseTerminal).toHaveBeenCalledExactlyOnceWith(terminal.id);
  expect(children.canvas).not.toHaveBeenCalled();
});

type RendererInput = Parameters<typeof useWorkspaceTabContentRenderer>[0];
function input(isLive: boolean): RendererInput {
  // Only fields read by this actual composition path; callbacks are never
  // invoked except the observed Canvas focus getter. The cast is test-only.
  return {
    canvasComposer: { focusPrompt: vi.fn() }, composer: {},
    conversation: { composerOwnerTab: null, composerClearance: { height: 0, gap: 0 }, isCanvasFocused: () => true,
      pinCanvas: vi.fn(), setComposerContext: vi.fn(), setWorkspaceComposerFocusRequest: vi.fn() },
    document: { documentAgent: { state: { run: null, results: {} } }, closeWorkspaceTab: vi.fn() },
    root: { routeState: { isLive }, restoredConversationSnapshots: {}, conversationResumeStates: {} },
    review: {}, shell: { setRepositoryFlowError: vi.fn() },
    workspace: { activeRepository: null, activeThread: { id: 'thread', worktreePath: null }, workspaceTabs: { tabs: [], activeId: '' }, setWorkspaceTabs: vi.fn() },
    workspaceCommands: { startNewHarnessChat: vi.fn(), prefillTerminalAgentPrompt: vi.fn() },
  } as unknown as RendererInput;
}
function Rendered({ value, tabs }: { value: RendererInput; tabs: WorkspaceTab[] }) {
  const render = useWorkspaceTabContentRenderer(value);
  return <>{tabs.map(tab => <div key={tab.id}>{render(tab)}</div>)}</>;
}
test('root uses its exact route state for every primary/split Canvas invocation', async () => {
  const first = props().tab;
  const second = { ...first, id: 'second', projectId: 'cp_second' } as WorkspaceTab;
  await act(async () => root.render(<Rendered value={input(true)} tabs={[first, second]} />));
  expect(children.canvas.mock.calls.slice(-2).map(call => (call[0] as CanvasViewProps).isVisible)).toEqual([true, true]);
  children.canvas.mockClear();
  await act(async () => root.render(<Rendered value={input(false)} tabs={[first, second]} />));
  const hidden = children.canvas.mock.calls.map(call => call[0] as CanvasViewProps);
  expect(hidden.map(canvas => canvas.isVisible)).toEqual([false, false]);
  expect(hidden.every(canvas => !canvas.isFocused())).toBe(true);
  children.canvas.mockClear();
  await act(async () => root.render(<Rendered value={input(true)} tabs={[first, second]} />));
  expect(children.canvas.mock.calls.map(call => (call[0] as CanvasViewProps).isVisible)).toEqual([true, true]);
});

test('adapter forwards visibility changes to PreviewTab so hidden previews pause rAF and decoders', async () => {
  const original = props();
  const preview = { id: 'preview-1', kind: 'preview', threadId: 'thread', projectId: 'cp_canvas', slug: 'canvas', title: 'Preview' } as WorkspaceTab;
  await act(async () => root.render(<WorkspaceTabContentAdapter {...original} tab={preview} />));
  await vi.waitFor(() => expect(children.preview).toHaveBeenCalled());
  expect(children.preview.mock.lastCall![0]).toMatchObject({ tab: preview, isVisible: true });
  await act(async () => root.render(<WorkspaceTabContentAdapter {...original} tab={preview} isVisible={false} />));
  expect(children.preview.mock.lastCall![0]).toMatchObject({ tab: preview, isVisible: false });
});
