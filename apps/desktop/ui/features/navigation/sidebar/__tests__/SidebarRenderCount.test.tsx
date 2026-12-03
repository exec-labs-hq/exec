import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { ConsoleShellRegion } from '../../../../app/console/composition/ConsoleShellRegion.js';
import { DEFAULT_PANELS } from '../model.js';

const counters = vi.hoisted(() => ({ sidebarRenders: 0 }));

vi.mock('../../../../platform/tauri/app.js', () => ({
  keepAwakeSupported: () => Promise.resolve(true),
  setKeepAwake: (active: boolean) => Promise.resolve(active),
  getProcessResources: () => Promise.resolve(null),
}));
vi.mock('../../../../app/console/shell/ConsoleTitleBar.js', () => ({
  ConsoleTitleBar: ({ title }: { title?: string | null }) => <div data-testid="title">{title}</div>,
}));
vi.mock('../../../../app/console/shell/QuitConfirmation.js', () => ({ QuitConfirmation: () => null }));
vi.mock('../../../projects/public.js', () => ({
  ProjectFlowOverlays: () => null,
  RepositoryWorktreePicker: () => null,
}));
vi.mock('../../command-palette/ExecCommandPalette.js', () => ({ ExecCommandPalette: () => null }));
vi.mock('../SidebarPrimaryActions.js', () => ({
  SidebarPrimaryActions: ({ activePage, onNavigate }: { activePage: string; onNavigate: (target: string) => void }) => (
    <button type="button" data-testid="voice-history-btn" data-active={String(activePage === 'voice-history')} onClick={() => onNavigate('voice-history')}>Voice history</button>
  ),
}));
vi.mock('../SidebarRepositoryPanel.js', () => ({ SidebarRepositoryPanel: () => null }));
vi.mock('../SidebarTasksPanel.js', () => ({ SidebarTasksPanel: () => null }));
vi.mock('../SidebarAccountButton.js', () => ({ SidebarAccountButton: () => null }));
vi.mock('../SidebarCollapsedAccount.js', () => ({ SidebarCollapsedAccount: () => null }));
vi.mock('../SidebarSettingsBody.js', () => ({
  SidebarSettingsBody: ({ settings }: { settings: { onTabChange: (tab: 'agents') => void } }) => (
    <button type="button" data-testid="tab-agents" onClick={() => settings.onTabChange('agents')}>Agents</button>
  ),
}));
vi.mock('../useThreadSessions.js', () => ({ useThreadSessions: () => ({ activeParallelCount: 0 }) }));
vi.mock('../../../orchestration/public.js', () => ({ useOptionalOrchestration: () => null }));
vi.mock('../useSidebarController.js', () => ({
  useSidebarController: () => {
    counters.sidebarRenders += 1;
    return {
      attentionCount: 0,
      memoryAttentionCount: 0,
      openRepositoryTarget: vi.fn(),
      paletteOpen: false,
      panels: DEFAULT_PANELS,
      repositoryMenuAnchor: createRef<HTMLButtonElement>(),
      repositoryMenuOpen: false,
      setPaletteOpen: vi.fn(),
      setPanels: vi.fn(),
      setRepositoryMenuOpen: vi.fn(),
      startRepositoryWork: vi.fn(),
    };
  },
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  counters.sidebarRenders = 0;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const stableWorkspace = { version: 1, repositories: [], threads: [] };
const stableTaskState = { tasks: [], nextCursor: null };
const stableToggleTheme = vi.fn();

function buildPorts(overrides: {
  topBarFileName?: string;
  route?: string;
  isSettingsRoute?: boolean;
  sidebarOpen?: boolean;
  navigate?: (route: string) => void;
  navigateExplicitly?: (route: string) => void;
  setRouteDirect?: (route: string) => void;
} = {}) {
  const navigate = overrides.navigate ?? vi.fn();
  const setRouteDirect = overrides.setRouteDirect ?? vi.fn();
  return {
    root: {
      currentUser: { id: 'user_1' },
      workspace: stableWorkspace,
      route: overrides.route ?? 'home',
      routeState: { isLive: false, isSettingsRoute: overrides.isSettingsRoute ?? false },
      themeMode: 'dark' as const,
      toggleTheme: stableToggleTheme,
      voiceInputEnabled: false,
      voice: { status: { live: false }, actions: { toggle: vi.fn() } },
      harnessConversationStates: {},
      homeDraft: { homeRepositoryId: null, prepareRepositoryWork: vi.fn() },
      repositoryDeleteTargetId: null,
      setRepositoryDeleteTargetId: vi.fn(),
      setRouteDirect,
      taskRuntimeState: {
        activeTaskConversationId: null,
        taskState: stableTaskState,
        refreshTasks: vi.fn(),
        loadMoreTasks: vi.fn(),
        taskWorkspaceError: null,
        setTaskWorkspaceError: vi.fn(),
      },
    },
    shell: {
      canBack: false,
      canForward: false,
      goBack: vi.fn(),
      goForward: vi.fn(),
      closeSettings: vi.fn(),
      navigate,
      navigateExplicitly: overrides.navigateExplicitly ?? vi.fn(),
      handleRepositoryAction: vi.fn(),
      runExplicitThreadAction: vi.fn(),
      repositoryFlowError: null,
      setRepositoryFlowError: vi.fn(),
      repositoryFlowRetry: undefined,
      retryRepositoryDefaults: vi.fn(),
      repositoryFlowBusy: false,
      operation: null,
      repositoryAction: null,
      cancelOperation: vi.fn(),
      repositoryDefaultsRoot: '/tmp',
      browseCloneLocation: vi.fn(),
      startClone: vi.fn(),
      startNewWorkForImportedRepository: vi.fn(),
      cancelCurrentOperation: vi.fn(),
      browseScaffoldParent: vi.fn(),
      startScaffold: vi.fn(),
      worktreeChoice: null,
      isQuitConfirmOpen: false,
      handleQuitConfirmationOpenChange: vi.fn(),
      confirmQuit: vi.fn(),
    },
    workspace: {
      isFullscreen: false,
      sidebarOpen: overrides.sidebarOpen ?? true,
      showSidePanel: vi.fn(),
      activeThreadId: null,
      leftRailWidth: 240,
      setLeftRailWidth: vi.fn(),
    },
    composer: { topBarFileName: overrides.topBarFileName ?? 'first.ts' },
    taskPanel: { sidebar: null },
    lifecycle: { openTaskConversation: vi.fn(), archiveTask: vi.fn() },
    document: { archiveThread: vi.fn(), deleteProject: vi.fn() },
    workspaceCommands: { openThreadConversation: vi.fn() },
    revealTasksRequest: 0,
  };
}

test('memoizes SidebarHost across unrelated re-renders and wires Voice history and Settings navigation', async () => {
  await act(async () => {
    root.render(<ConsoleShellRegion onTitleBarDoubleClick={vi.fn()} onTitleBarMouseDown={vi.fn()} ports={buildPorts({ topBarFileName: 'a.ts' }) as never} />);
  });
  const afterInitial = counters.sidebarRenders;

  for (const file of ['b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts']) {
    await act(async () => {
      root.render(<ConsoleShellRegion onTitleBarDoubleClick={vi.fn()} onTitleBarMouseDown={vi.fn()} ports={buildPorts({ topBarFileName: file }) as never} />);
    });
  }

  expect(counters.sidebarRenders).toBe(afterInitial);

  const navigateHistory = vi.fn();
  await act(async () => {
    root.render(<ConsoleShellRegion onTitleBarDoubleClick={vi.fn()} onTitleBarMouseDown={vi.fn()} ports={buildPorts({ route: 'voice-history', navigateExplicitly: navigateHistory }) as never} />);
  });
  const historyButton = host.querySelector<HTMLButtonElement>('[data-testid="voice-history-btn"]')!;
  expect(historyButton.getAttribute('data-active')).toBe('true');
  await act(async () => historyButton.click());
  expect(navigateHistory).toHaveBeenCalledWith('voice-history');

  // Settings tab changes route via shell.navigate (participating in history & leave guards), never setRouteDirect.
  const navigateTab = vi.fn();
  const setRouteDirect = vi.fn();
  await act(async () => {
    root.render(
      <ConsoleShellRegion
        onTitleBarDoubleClick={vi.fn()}
        onTitleBarMouseDown={vi.fn()}
        ports={buildPorts({ route: 'settings', isSettingsRoute: true, navigate: navigateTab, setRouteDirect }) as never}
      />,
    );
  });
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="tab-agents"]')?.click());
  expect(navigateTab).toHaveBeenCalledWith('settings:agents');
  expect(setRouteDirect).not.toHaveBeenCalled();
});
