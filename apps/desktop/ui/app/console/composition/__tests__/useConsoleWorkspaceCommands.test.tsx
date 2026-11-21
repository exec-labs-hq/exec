import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';

import { useConsoleWorkspaceCommands } from '../runtime/useConsoleWorkspaceCommands.js';

const { mocks, stubs } = vi.hoisted(() => ({
  mocks: { useComputerTabCommands: vi.fn(() => ({ createComputerTab: () => '' })) },
  stubs: (names: readonly string[]) => Object.fromEntries(names.map((name) => [name, () => ({})])),
}));

vi.mock('../../../../features/conversations/public.js', () =>
  stubs(['useHarnessRecoveryCommands', 'useThreadConversationNavigation']));
vi.mock('../../../../features/orchestration/public.js', () => stubs(['useDelegatedWorkerTabs']));
vi.mock('../../../../features/studio/public.js', () => stubs(['useCanvasTabCommands']));
vi.mock('../../../../features/reviews/public.js', () =>
  stubs(['useOpenReviewFinding', 'useReviewFindingComposerAction']));
vi.mock('../../../../features/terminal/public.js', () => ({
  ...stubs(['useAgentSessionCommands', 'useTerminalPromptDelivery']),
  useTerminalAgentCatalog: () => ({ items: [] }),
  createTerminalSessionId: () => '',
  sendTerminalContinuation: () => undefined,
  sendTerminalPrompt: () => undefined,
}));
vi.mock('../../../../features/workspace/public.js', () => ({
  useTabDetachHost: () => ({ detachTab: async () => undefined, returnTab: async () => undefined }),
  isGenericDetachable: () => false,
  ...stubs([
    'useBrowserTabCommands',
    'useMarkdownTabCommands',
    'useOpenUnsavedWorkspaceChange',
    'useOpenWorkspaceDiff',
    'useOpenWorkspaceFile',
    'usePendingSplitFile',
    'useWorkspaceDiffTabHydration',
    'useWorkspaceFileTabHydration',
    'useWorkspaceSplitCommands',
    'useWorkspaceTabDismissal',
  ]),
  useComputerTabCommands: mocks.useComputerTabCommands,
}));

type Input = Parameters<typeof useConsoleWorkspaceCommands>[0];

test('the console listens for agent computer use and opens the mirror beside the work', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const workspace = {
    activeThreadId: 'thread-1',
    setWorkspaceRailVisibility: vi.fn(),
    setWorkspaceSplit: vi.fn(),
    setWorkspaceTabs: vi.fn(),
    workspaceTabsRef: { current: { tabs: [], activeId: '' } },
  };
  const root = { setRouteDirect: vi.fn(), voice: { actions: {} }, workspace: {} };
  const input = { conversation: {}, root, shell: {}, terminal: {}, workspace } as unknown as Input;

  function Harness(): null {
    useConsoleWorkspaceCommands(input);
    return null;
  }

  const host = document.createElement('div');
  const reactRoot = createRoot(host);
  await act(async () => reactRoot.render(<Harness />));

  expect(mocks.useComputerTabCommands).toHaveBeenCalledWith({
    activeThreadId: 'thread-1',
    setRouteDirect: root.setRouteDirect,
    setWorkspaceRailVisibility: workspace.setWorkspaceRailVisibility,
    setWorkspaceSplit: workspace.setWorkspaceSplit,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabsRef: workspace.workspaceTabsRef,
  });
  await act(async () => reactRoot.unmount());
});
