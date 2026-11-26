import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';

const seen = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock('../../../../features/workspace/public.js', () => ({
  useTabDetachHost: () => ({ detachTab: async () => undefined, returnTab: async () => undefined }),
  isGenericDetachable: () => false,
  WorkspaceTabContentAdapter: (props: Record<string, unknown>) => { seen.props = props; return null; },
}));
vi.mock('../../../../features/conversations/public.js', async () => ({
  TurnArtifactsProvider: (await import('../../../../features/conversations/transcript/runtime/turn-artifacts-context.js')).TurnArtifactsProvider,
  TurnResourcesProvider: (await import('../../../../features/conversations/transcript/runtime/turn-resources-context.js')).TurnResourcesProvider,
  useForkContinuation: () => ({ forkToManaged: vi.fn(), forkToTerminal: vi.fn() }),
}));
import { useWorkspaceTabContentRenderer } from '../render/useWorkspaceTabContentRenderer.js';

const canvas = { id: 'canvas-a', kind: 'canvas', threadId: 't', projectId: 'cp_1', slug: 'a', title: 'A', pageId: null };
const chat = { id: 'chat', kind: 'chat', threadId: 't', sessionId: null, harnessId: null, selectedModelId: null, title: 'Chat' };

function Probe({ tab, focusPrompt, canvasPromptEnabled }: {
  tab: unknown; focusPrompt: ReturnType<typeof vi.fn>; canvasPromptEnabled: boolean;
}) {
  const render = useWorkspaceTabContentRenderer({
    canvasComposer: { focusPrompt } as never,
    composer: {} as never,
    conversation: {
      composerOwnerTab: null, canvasPromptEnabled, composerClearance: { height: 0, gap: 0 }, pinCanvas: vi.fn(), releaseCanvasPin: vi.fn(),
      activateWorkspaceTab: vi.fn(), isCanvasFocused: vi.fn(),
      setComposerContext: vi.fn(), resumeManagedConversation: vi.fn(),
      setWorkspaceComposerFocusRequest: vi.fn(),
    } as never,
    document: { documentAgent: { state: { run: null, results: {} } }, closeWorkspaceTab: vi.fn() } as never,
    root: { restoredConversationSnapshots: {}, conversationResumeStates: {}, routeState: { isLive: true } } as never,
    review: {} as never,
    shell: { navigate: vi.fn(), setRepositoryFlowError: vi.fn() } as never,
    workspace: { activeThread: null, activeRepository: null, workspaceTabs: { tabs: [], activeId: '' }, setWorkspaceTabs: vi.fn() } as never,
    workspaceCommands: {} as never,
  });
  return <>{render(tab as never)}</>;
}

async function mount(tab: unknown, canvasPromptEnabled = true) {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const focusPrompt = vi.fn(() => 'queued');
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe tab={tab} focusPrompt={focusPrompt} canvasPromptEnabled={canvasPromptEnabled} />));
  await act(async () => root.unmount());
  return { props: seen.props!, focusPrompt };
}

test('a Canvas tab gets the prompt intent bound to that tab', async () => {
  const { props, focusPrompt } = await mount(canvas);
  (props.onCanvasFocusPrompt as (intent: unknown) => void)({ kind: 'selection' });
  expect(focusPrompt).toHaveBeenCalledExactlyOnceWith(canvas, { kind: 'selection' });
});

test('a tab that is not a Canvas gets no prompt intent', async () => {
  const { props } = await mount(chat);
  expect(props.onCanvasFocusPrompt).toBeUndefined();
});

// Regression: a Canvas beside a terminal agent offered "ask the chat" entries that have no chat to land in.
test('a Canvas gets no prompt intent while a terminal agent drives the worktree', async () => {
  const { props, focusPrompt } = await mount(canvas, false);
  expect(props.onCanvasFocusPrompt).toBeUndefined();
  expect(focusPrompt).not.toHaveBeenCalled();
});
