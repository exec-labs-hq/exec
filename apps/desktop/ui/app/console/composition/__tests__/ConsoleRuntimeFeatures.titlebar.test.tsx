import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { TaskPanelPresentation } from '../../../../features/tasks/public.js';
import { ConsoleRuntimeFeatures } from '../ConsoleRuntimeFeatures.js';

const panelState = vi.hoisted(() => ({
  setPanel: null as null | ((panel: TaskPanelPresentation) => void),
}));

vi.mock('../../shell/useConsoleDocumentTitle.js', () => ({ useConsoleDocumentTitle: () => {} }));
vi.mock('../../../../features/terminal/public.js', () => ({
  useTerminalTabCommands: () => ({ openFreshTerminalAgentTab: vi.fn(), createTerminalTab: vi.fn(), createTerminalAgentTab: vi.fn() }),
}));
vi.mock('../../../../features/workspace/public.js', () => ({
  MarkdownLinkProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../../../../features/agents/public.js', () => ({ rememberLastChatAgent: vi.fn() }));
vi.mock('../../../../features/voice/public.js', () => ({ rememberLastPersonalBot: vi.fn() }));
vi.mock('../../../../features/tasks/public.js', () => ({
  CLOSED_PANEL_PRESENTATION: { hideComposer: false, composerRightInset: 0, sidebar: null },
  BotCreationProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../../../../features/onboarding/public.js', () => ({ OnboardingGate: () => null }));
vi.mock('../ConsoleAppLayout.js', () => ({ ConsoleAppLayout: () => null }));
vi.mock('../runtime/useTaskAskAbout.js', () => ({ useTaskAskAbout: () => ({ items: [], add: vi.fn(), remove: vi.fn(), clear: vi.fn() }) }));
vi.mock('../render/useLiveTaskChatRenderer.js', () => ({
  useLiveTaskChatRenderer: (opts: { onTaskPanelPresentation: (panel: TaskPanelPresentation) => void }) => {
    panelState.setPanel = opts.onTaskPanelPresentation;
    return () => null;
  },
}));
vi.mock('../render/useWorkspaceTabContentRenderer.js', () => ({ useWorkspaceTabContentRenderer: () => () => null }));
vi.mock('../render/useWorkspaceTabStripRenderer.js', () => ({ useWorkspaceTabStripRenderer: () => () => null }));
vi.mock('../runtime/useConsoleCanvasComposer.js', () => ({ useConsoleCanvasComposer: () => ({}) }));
vi.mock('../runtime/useConsoleLibrary.js', () => ({ useConsoleLibrary: () => ({}) }));
vi.mock('../runtime/useConsoleComposerRuntime.js', () => ({
  useConsoleComposerRuntime: () => ({
    topBarFileName: null,
    voiceDestination: { chooseDestination: vi.fn() },
    promptDestination: { created: vi.fn() },
  }),
}));
vi.mock('../runtime/useConsoleConversationCore.js', () => ({
  useConsoleConversationCore: () => ({
    promptCanvas: null,
    contextItems: [],
    onRemoveContextItem: vi.fn(),
    onContextConsumed: vi.fn(),
    pinCanvas: vi.fn(),
    releaseCanvasPin: vi.fn(),
    setWorkspaceComposerFocusRequest: vi.fn(),
    postComposerDraftRequest: vi.fn(),
  }),
}));
vi.mock('../runtime/useConsoleConversationLifecycle.js', () => ({
  useConsoleConversationLifecycle: () => ({ openTaskConversation: vi.fn() }),
}));
vi.mock('../runtime/useConsoleDocumentRuntime.js', () => ({ useConsoleDocumentRuntime: () => ({}) }));
vi.mock('../runtime/useConsoleHomeFlows.js', () => ({ useConsoleHomeFlows: () => ({}) }));
vi.mock('../runtime/usePlansAssembly.js', () => ({ usePlansAssembly: () => ({}) }));
vi.mock('../runtime/useConsoleReviewLauncher.js', () => ({ useConsoleReviewLauncher: () => ({ modal: null }) }));
vi.mock('../runtime/useConsoleWorkspaceCommands.js', () => ({
  useConsoleWorkspaceCommands: () => ({ prefillTerminalAgentPrompt: vi.fn(), openBrowserUrl: vi.fn() }),
}));

let rootEl: HTMLDivElement;
let host: HTMLDivElement;
let reactRoot: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  panelState.setPanel = null;
  rootEl = document.createElement('div');
  rootEl.id = 'root';
  document.body.append(rootEl);
  host = document.createElement('div');
  document.body.append(host);
  reactRoot = createRoot(host);
});

afterEach(async () => {
  await act(async () => reactRoot.unmount());
  host.remove();
  rootEl.remove();
});

function buildProps(overrides: {
  route?: string;
  isLive?: boolean;
  activeTaskConversationId?: string | null;
  activeThreadId?: string | null;
  tabsCount?: number;
  sidebarOpen?: boolean;
}) {
  const route = overrides.route ?? 'live';
  const isLive = overrides.isLive ?? (route === 'live');
  const tabs = Array.from({ length: overrides.tabsCount ?? 0 }, (_, idx) => ({ id: `tab-${idx}` }));
  return {
    root: {
      currentUser: { id: 'acct-1' },
      route,
      routeState: { isLive },
      setRouteDirect: vi.fn(),
      setWorkspace: vi.fn(),
      harnessReadyByConversation: { current: {} },
      homeDraft: { seedPendingComposerDraft: vi.fn(), homeAgent: { harnessId: null, modelId: null } },
      taskRuntimeState: {
        activeTaskConversationId: overrides.activeTaskConversationId ?? null,
        activeTaskConversationRef: { current: overrides.activeTaskConversationId ?? null },
        refreshTasks: vi.fn(),
      },
      voiceInputEnabled: false,
      voice: { status: { live: false }, actions: { start: vi.fn() } },
    },
    shell: {
      repositoryFlowBusy: false,
      setRepositoryFlowBusy: vi.fn(),
      setRepositoryFlowError: vi.fn(),
      resolveRepositoryWorktree: vi.fn(),
      captureExplicitThreadAction: vi.fn(),
      runExplicitThreadAction: vi.fn(),
    },
    workspace: {
      activeThread: overrides.activeThreadId ? { id: overrides.activeThreadId } : null,
      activeThreadId: overrides.activeThreadId ?? null,
      stageWorkspaceTabsForThread: vi.fn(),
      setWorkspaceTabs: vi.fn(),
      workspaceTabs: { tabs, activeId: tabs[0]?.id ?? '' },
      openThreadWorkspace: vi.fn(),
      rightPanel: true,
      leftRailWidth: 280,
      rightRailWidth: 300,
      sidebarOpen: overrides.sidebarOpen ?? true,
      isFullscreen: false,
      showSidePanel: vi.fn(),
    },
  } as unknown as ComponentProps<typeof ConsoleRuntimeFeatures>;
}

test('navigating from a Bot to Settings or Plans drops taskActive and botHeader so titlebar uses sidebar mode', async () => {
  await act(async () => {
    reactRoot.render(
      <ConsoleRuntimeFeatures
        {...buildProps({ route: 'live', activeTaskConversationId: 'bot-1', sidebarOpen: true })}
      />,
    );
  });
  expect(rootEl.dataset.titlebar).toBe('full');

  await act(async () => {
    reactRoot.render(
      <ConsoleRuntimeFeatures
        {...buildProps({ route: 'settings', isLive: false, activeTaskConversationId: 'bot-1', sidebarOpen: true })}
      />,
    );
  });
  expect(rootEl.dataset.titlebar).toBe('sidebar');

  await act(async () => {
    panelState.setPanel?.({
      hideComposer: false,
      composerRightInset: 0,
      sidebar: { open: true, toggle: vi.fn(), inHeader: true },
    });
  });
  await act(async () => {
    reactRoot.render(
      <ConsoleRuntimeFeatures
        {...buildProps({ route: 'plans', isLive: false, activeTaskConversationId: 'bot-1', sidebarOpen: false })}
      />,
    );
  });
  expect(rootEl.dataset.titlebar).toBe('full');
});

test('an empty live worktree with collapsed sidebar uses full titlebar instead of compact', async () => {
  await act(async () => {
    reactRoot.render(
      <ConsoleRuntimeFeatures
        {...buildProps({ route: 'live', activeThreadId: 'th-1', tabsCount: 0, sidebarOpen: false })}
      />,
    );
  });
  expect(rootEl.dataset.titlebar).toBe('full');

  await act(async () => {
    reactRoot.render(
      <ConsoleRuntimeFeatures
        {...buildProps({ route: 'live', activeThreadId: 'th-1', tabsCount: 1, sidebarOpen: false })}
      />,
    );
  });
  expect(rootEl.dataset.titlebar).toBe('compact');
});
