import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { WorkspaceTabContentAdapter, type WorkspaceTabContentAdapterProps } from '../components/WorkspaceTabContentAdapter.js';
import type { CanvasViewProps, EditorViewProps } from '../../studio/public.js';

const calls = vi.hoisted(() => ({ canvas: vi.fn(), editor: vi.fn(), terminal: vi.fn() }));
vi.mock('../../studio/canvas-view-public.js', () => ({ CanvasView: (props: unknown) => { calls.canvas(props); return null; } }));
vi.mock('../../studio/editor-view-public.js', () => ({ EditorView: (props: unknown) => { calls.editor(props); return null; } }));
vi.mock('../../terminal/public.js', () => ({ TerminalView: (props: unknown) => { calls.terminal(props); return null; } }));
vi.mock('../../conversations/transcript/public.js', () => ({ HarnessThreadView: () => null }));
vi.mock('../documents/large-file/public.js', () => ({ LargeFileView: () => null }));
vi.mock('../documents/markdown/public.js', () => ({ MarkdownDocumentView: () => null }));
vi.mock('../documents/code/public.js', () => ({ CodeEditor: () => null }));
vi.mock('../documents/output/public.js', () => ({ OutputView: () => null }));
vi.mock('../documents/reader/public.js', () => ({ DocumentView: () => null }));
vi.mock('../diffs/public.js', () => ({ DiffView: () => null }));
vi.mock('../browser/public.js', () => ({ BrowserView: () => null }));
vi.mock('../computer/public.js', () => ({ ComputerView: () => null }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

function props(): WorkspaceTabContentAdapterProps {
  return {
    tab: { id: 'canvas', kind: 'canvas', threadId: 'thread', projectId: 'cp_canvas', slug: 'canvas', title: 'Canvas', pageId: 'page-2' },
    bottomInset: 84, worktreePath: null, snapshots: {}, resumeState: undefined,
    agentOwnedDocumentId: null, onReconnect: vi.fn(), onStartNewChat: vi.fn(),
    onOpenOutput: vi.fn(), onConversationStateChange: vi.fn(),
    onViewChanges: vi.fn(), onReviewChanges: vi.fn(), onMarkdownChange: vi.fn(),
    onMarkdownSave: vi.fn(), onEditDiagnosticsChange: vi.fn(), onEditChange: vi.fn(),
    onEditSave: vi.fn(), onDiffModeChange: vi.fn(), onDiffChange: vi.fn(), onDiffSave: vi.fn(),
    onCloseTerminal: vi.fn(), onNavigate: vi.fn(),
    onActivateCanvas: vi.fn(), onCloseCanvas: vi.fn(), onIsCanvasFocused: vi.fn(() => false),
  };
}

test.each(['onActivateCanvas', 'onCloseCanvas', 'onIsCanvasFocused'] as const)(
  'missing %s refuses an editable Canvas branch and never uses terminal close', async (missing) => {
    const input = props(); input[missing] = undefined;
    await act(async () => root.render(<WorkspaceTabContentAdapter {...input} />));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('Canvas could not be opened.');
    expect(calls.canvas).not.toHaveBeenCalled();
    expect(calls.terminal).not.toHaveBeenCalled();
    expect(input.onCloseTerminal).not.toHaveBeenCalled();
  },
);

test('Canvas delegates durable tab/inset and retains the exact activation/close/focus owner', async () => {
  const input = props();
  await act(async () => root.render(<WorkspaceTabContentAdapter {...input} />));
  const canvas = calls.canvas.mock.lastCall![0] as CanvasViewProps;
  expect(canvas.tab).toBe(input.tab);
  expect(canvas.bottomInset).toBe(84);
  expect(canvas.onActivate).toBe(input.onActivateCanvas);
  expect(canvas.onClose).toBe(input.onCloseCanvas);
  expect(canvas.isFocused()).toBe(false);
  expect(input.onIsCanvasFocused).toHaveBeenCalledWith(input.tab.id);
  (input.onIsCanvasFocused as ReturnType<typeof vi.fn>).mockReturnValue(true);
  expect(canvas.isFocused()).toBe(true);
  canvas.onClose(input.tab.id);
  expect(input.onCloseCanvas).toHaveBeenCalledWith(input.tab.id);
  expect(input.onCloseTerminal).not.toHaveBeenCalled();
});

test('Canvas forwards the owner prompt port, and omits it when the owner has none', async () => {
  const input = props();
  const onCanvasFocusPrompt = vi.fn();
  await act(async () => root.render(<WorkspaceTabContentAdapter {...input} onCanvasFocusPrompt={onCanvasFocusPrompt} />));
  const connected = calls.canvas.mock.lastCall![0] as CanvasViewProps;
  expect(connected.onFocusPrompt).toBe(onCanvasFocusPrompt);
  await act(async () => root.render(<WorkspaceTabContentAdapter {...input} />));
  const bare = calls.canvas.mock.lastCall![0] as CanvasViewProps;
  expect(bare.onFocusPrompt).toBeUndefined();
});

const editorTab = (input: WorkspaceTabContentAdapterProps) => ({ ...input.tab, surface: 'editor' as const });

test('a tab on the editor surface opens the video editor, never the canvas', async () => {
  const input = props();
  const tab = editorTab(input);
  await act(async () => root.render(<WorkspaceTabContentAdapter {...input} tab={tab} />));
  await vi.waitFor(() => expect(calls.editor).toHaveBeenCalled());
  const editor = calls.editor.mock.lastCall![0] as EditorViewProps;
  expect(calls.canvas).not.toHaveBeenCalled();
  expect(editor.tab).toBe(tab);
  expect(editor.bottomInset).toBe(84);
  expect(editor.onActivate).toBe(input.onActivateCanvas);
  expect(editor.onClose).toBe(input.onCloseCanvas);
  expect(editor.isFocused()).toBe(false);
  expect(input.onIsCanvasFocused).toHaveBeenCalledWith(tab.id);
});

test('the editor gets prompt, preview, and project opening without a pop-out action', async () => {
  const input = props();
  const onCanvasFocusPrompt = vi.fn();
  const onOpenCanvas = vi.fn();
  const editorPreview = { open: false, windowKey: null, onOpen: vi.fn(), onReturn: vi.fn() };
  await act(async () => root.render(
    <WorkspaceTabContentAdapter {...input} tab={editorTab(input)} onCanvasFocusPrompt={onCanvasFocusPrompt} editorPreview={editorPreview} onOpenCanvas={onOpenCanvas} onPopOutCanvas={vi.fn()} />,
  ));
  await vi.waitFor(() => expect(calls.editor).toHaveBeenCalled());
  const editor = calls.editor.mock.lastCall![0] as EditorViewProps & Record<string, unknown>;
  expect(editor.onFocusPrompt).toBe(onCanvasFocusPrompt);
  expect(editor.preview).toBe(editorPreview);
  expect(editor.onOpenCanvas).toBe(onOpenCanvas);
  expect(editor.onOpenWindow).toBeUndefined();
});

test('the canvas does not receive the editor preview port', async () => {
  const input = props();
  await act(async () => root.render(
    <WorkspaceTabContentAdapter {...input} editorPreview={{ open: false, windowKey: null, onOpen: vi.fn(), onReturn: vi.fn() }} />,
  ));
  await vi.waitFor(() => expect(calls.canvas).toHaveBeenCalled());
  expect((calls.canvas.mock.lastCall![0] as Record<string, unknown>).preview).toBeUndefined();
  expect(calls.editor).not.toHaveBeenCalled();
});
