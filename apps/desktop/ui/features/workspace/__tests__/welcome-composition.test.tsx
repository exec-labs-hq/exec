// Actual adapter and root renderer. Replace child features only to observe the
// existing cross-feature props; both split panes use this same root callback.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useWorkspaceTabContentRenderer } from '../../../app/console/composition/render/useWorkspaceTabContentRenderer.js';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';

const children = vi.hoisted(() => ({ canvas: vi.fn(), terminal: vi.fn() }));
vi.mock('../../studio/canvas-view-public.js', () => ({ CanvasView: (props: unknown) => { children.canvas(props); return null; } }));
vi.mock('../../terminal/public.js', () => ({ TerminalView: (props: unknown) => { children.terminal(props); return null; } }));
vi.mock('../../conversations/public.js', async () => ({
  TurnArtifactsProvider: (await import('../../conversations/transcript/runtime/turn-artifacts-context.js')).TurnArtifactsProvider,
  TurnResourcesProvider: (await import('../../conversations/transcript/runtime/turn-resources-context.js')).TurnResourcesProvider,
  useForkContinuation: () => ({ forkToManaged: () => {}, forkToTerminal: () => {} }),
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
test('a new managed chat focuses its existing composer from the welcome card', async () => {
  const value = input(true);
  const tab: WorkspaceTab = { id: 'draft', kind: 'chat', title: 'New chat', sessionId: null,
    threadId: 'thread', harnessId: null, selectedModelId: null };
  await act(async () => root.render(<Rendered value={value} tabs={[tab]} />));
  expect(container.textContent).toContain('Ready when you are');
  const action = [...container.querySelectorAll('button')].find(button => button.textContent === 'Plan a project');
  expect(action).toBeDefined();
  await act(async () => action?.click());
  const releaseTarget = vi.mocked(value.conversation.promptDestination!.onSelectConversation);
  expect(releaseTarget).toHaveBeenCalledOnce();
  expect(releaseTarget.mock.invocationCallOrder[0]!).toBeLessThan(
    vi.mocked(value.conversation.postComposerDraftRequest).mock.invocationCallOrder[0]!,
  );
  expect(value.conversation.activateWorkspaceTab).toHaveBeenCalledExactlyOnceWith('draft');
  expect(value.conversation.postComposerDraftRequest).toHaveBeenCalledExactlyOnceWith({
    targetTabId: 'draft', text: 'Help me plan a project. Ask what I want to build or accomplish, then suggest a practical approach and clear next steps.', replace: true,
  });
  const focusRequest = vi.mocked(value.conversation.setWorkspaceComposerFocusRequest);
  expect(focusRequest).toHaveBeenCalledOnce();
  const increment = focusRequest.mock.lastCall![0];
  expect(typeof increment === 'function' ? increment(3) : increment).toBe(4);
  expect(value.workspaceCommands.startNewHarnessChat).not.toHaveBeenCalled();
  expect(children.terminal).not.toHaveBeenCalled();
});

type RendererInput = Parameters<typeof useWorkspaceTabContentRenderer>[0];
function input(isLive: boolean): RendererInput {
  // The composition test supplies the ports used by these tab branches.
  return {
    canvasComposer: { focusPrompt: vi.fn() }, composer: {},
    conversation: { composerOwnerTab: null, promptDestination: { onSelectConversation: vi.fn() },
      composerClearance: { height: 0, gap: 0 }, isCanvasFocused: () => true,
      postComposerDraftRequest: vi.fn(), pinCanvas: vi.fn(), activateWorkspaceTab: vi.fn(), setComposerContext: vi.fn(), setWorkspaceComposerFocusRequest: vi.fn() },
    document: { documentAgent: { state: { run: null, results: {} } }, closeWorkspaceTab: vi.fn() },
    root: { routeState: { isLive }, restoredConversationSnapshots: {}, conversationResumeStates: {} },
    review: {}, shell: { setRepositoryFlowError: vi.fn() },
    workspace: { activeRepository: null, activeThread: { id: 'thread', worktreePath: null }, setWorkspaceTabs: vi.fn() },
    workspaceCommands: { startNewHarnessChat: vi.fn(), prefillTerminalAgentPrompt: vi.fn() },
  } as unknown as RendererInput;
}
function Rendered({ value, tabs }: { value: RendererInput; tabs: WorkspaceTab[] }) {
  const render = useWorkspaceTabContentRenderer(value);
  return <>{tabs.map(tab => <div key={tab.id}>{render(tab)}</div>)}</>;
}

test('terminal tabs keep the CLI surface without a welcome card', async () => {
  const terminal = { id: 'terminal', kind: 'terminal', threadId: 'thread', title: 'Terminal', slotId: 'slot', cwd: '/private/tmp' } as WorkspaceTab;
  await act(async () => root.render(<Rendered value={input(true)} tabs={[terminal]} />));
  expect(children.terminal).toHaveBeenCalledOnce();
  expect(container.textContent).not.toContain('Ready when you are');
});
