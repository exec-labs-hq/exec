import { useCallback, useMemo, useRef, type ComponentProps } from 'react';
import { showErrorToast } from '../../../components/toast.js';
import { loopRunRoute } from '../../../features/loops/public.js';
import type { RepositoryAction, SidebarProps } from '../../../features/navigation/public.js';
import { ProjectFlowOverlays, RepositoryWorktreePicker } from '../../../features/projects/public.js';
import { countWorkingAgents, useKeepAwake, type KeepAwakeMode } from '../../../features/resources/public.js';
import { routeForSettingsTab, settingsTabForRoute, type SettingsTab } from '../../../features/settings/public.js';
import { ConsoleSidebarRegion } from '../shell/ConsoleSidebarRegion.js';
import { ConsoleTitleBar } from '../shell/ConsoleTitleBar.js';
import { QuitConfirmation } from '../shell/QuitConfirmation.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

interface ConsoleShellRegionProps {
  onTitleBarDoubleClick: ComponentProps<typeof ConsoleTitleBar>['onDoubleClick'];
  onTitleBarMouseDown: ComponentProps<typeof ConsoleTitleBar>['onMouseDown'];
  ports: ConsoleCompositionPorts;
}

/** Renders the Console shell controls and overlays from explicit runtime ports. */
export function ConsoleShellRegion({ onTitleBarDoubleClick, onTitleBarMouseDown, ports }: ConsoleShellRegionProps): React.JSX.Element {
  const { root, shell, workspace, document } = ports;
  const { route, routeState, themeMode, toggleTheme, taskRuntimeState } = root;
  const portsRef = useRef(ports);
  portsRef.current = ports;

  const taskSidebar = routeState.isLive ? ports.taskPanel.sidebar : null;
  const keepAwake = useKeepAwake(countWorkingAgents(root.harnessConversationStates));

  const onBotIdentitySaved = useCallback(() => { void portsRef.current.root.taskRuntimeState.refreshTasks(); }, []);
  const onSettingsTabChange = useCallback((tab: SettingsTab) => { portsRef.current.shell.navigate(routeForSettingsTab(tab)); }, []);
  const onCloseSettings = useCallback(() => { portsRef.current.shell.closeSettings(); }, []);
  const onOpenInbox = useCallback(() => { portsRef.current.shell.navigate('notifications'); }, []);
  const onOpenUsage = useCallback(() => { portsRef.current.shell.navigate('settings:usage'); }, []);
  const onToggleVoice = useCallback(() => {
    void portsRef.current.root.voice.actions.toggle().catch(() => {
      showErrorToast("Couldn't start voice. Check permissions or network and try again.", 'voice:toggle');
    });
  }, []);
  const onExpand = useCallback(() => { portsRef.current.workspace.showSidePanel('left', true); }, []);
  const onResizeWidth = useCallback((width: number) => { portsRef.current.workspace.setLeftRailWidth(width); }, []);
  const onNavigate = useCallback((target: string) => { portsRef.current.shell.navigateExplicitly(target); }, []);
  const onRepositoryAction = useCallback((action: RepositoryAction) => { portsRef.current.shell.handleRepositoryAction(action); }, []);
  const onStartRepositoryWork = useCallback((repositoryId: string) => {
    portsRef.current.root.homeDraft.prepareRepositoryWork(repositoryId);
    portsRef.current.shell.navigate('home');
  }, []);
  const onRemoveThread = useCallback((threadId: string) => { void portsRef.current.document.archiveThread(threadId); }, []);
  const onDeleteRepository = useCallback((repositoryId: string) => { portsRef.current.root.setRepositoryDeleteTargetId(repositoryId); }, []);
  const onOpenTask = useCallback((conversationId: string) => { portsRef.current.lifecycle.openTaskConversation(conversationId); }, []);
  const onArchiveTask = useCallback((conversationId: string) => portsRef.current.lifecycle.archiveTask(conversationId), []);
  const onLoadMoreTasks = useCallback(() => { void portsRef.current.root.taskRuntimeState.loadMoreTasks(); }, []);
  const onOpenLoopRun = useCallback((loopId: string, runId: string) => { portsRef.current.shell.navigate(loopRunRoute(loopId, runId)); }, []);
  const onOpenOrchestrationConversation = useCallback((threadId: string, conversationId: string) => {
    void portsRef.current.shell.runExplicitThreadAction(threadId, () => portsRef.current.workspaceCommands.openThreadConversation(threadId, conversationId));
  }, []);

  const activeSettingsTab = routeState.isSettingsRoute ? settingsTabForRoute(route) : null;
  const settings = useMemo(
    () => (activeSettingsTab ? { activeTab: activeSettingsTab, onTabChange: onSettingsTabChange, onClose: onCloseSettings } : undefined),
    [activeSettingsTab, onCloseSettings, onSettingsTabChange],
  );
  const voiceShortcut = useMemo(
    () => (root.voiceInputEnabled ? { live: root.voice.status.live, onToggle: onToggleVoice } : undefined),
    [onToggleVoice, root.voice.status.live, root.voiceInputEnabled],
  );
  const keepAwakeShortcut = useMemo(
    () => ({ supported: keepAwake.supported, mode: keepAwake.mode, active: keepAwake.active, onChange: keepAwake.setMode as (mode: KeepAwakeMode) => void }),
    [keepAwake.active, keepAwake.mode, keepAwake.setMode, keepAwake.supported],
  );
  const inboxActive = route === 'notifications';
  const shortcuts = useMemo<SidebarProps['shortcuts']>(
    () => ({
      inboxActive,
      onOpenInbox,
      onOpenUsage,
      themeMode,
      onToggleTheme: toggleTheme,
      voice: voiceShortcut,
      keepAwake: keepAwakeShortcut,
    }),
    [inboxActive, keepAwakeShortcut, onOpenInbox, onOpenUsage, themeMode, toggleTheme, voiceShortcut],
  );

  const accountId = root.currentUser?.id ?? null;
  const activePage = routeState.isLive ? '' : route;
  const collapsed = !workspace.sidebarOpen;
  const sidebar = useMemo<SidebarProps>(
    () => ({
      accountId,
      onBotIdentitySaved,
      workspace: root.workspace,
      activeThreadId: workspace.activeThreadId,
      selectedRepositoryId: root.homeDraft.homeRepositoryId,
      activeTaskConversationId: taskRuntimeState.activeTaskConversationId,
      activePage,
      settings,
      shortcuts,
      revealTasksRequest: ports.revealTasksRequest,
      collapsed,
      onExpand,
      width: workspace.leftRailWidth,
      onResizeWidth,
      onNavigate,
      onRepositoryAction,
      onStartRepositoryWork,
      onRemoveThread,
      onDeleteRepository,
      taskState: taskRuntimeState.taskState,
      onOpenTask,
      onArchiveTask,
      onLoadMoreTasks,
      onOpenLoopRun,
      onOpenOrchestrationConversation,
    }),
    [
      accountId,
      activePage,
      collapsed,
      onArchiveTask,
      onBotIdentitySaved,
      onDeleteRepository,
      onExpand,
      onLoadMoreTasks,
      onNavigate,
      onOpenLoopRun,
      onOpenOrchestrationConversation,
      onOpenTask,
      onRemoveThread,
      onRepositoryAction,
      onResizeWidth,
      onStartRepositoryWork,
      ports.revealTasksRequest,
      root.homeDraft.homeRepositoryId,
      root.workspace,
      settings,
      shortcuts,
      taskRuntimeState.activeTaskConversationId,
      taskRuntimeState.taskState,
      workspace.activeThreadId,
      workspace.leftRailWidth,
    ],
  );

  return (
    <>
      <ConsoleTitleBar
        isFullscreen={workspace.isFullscreen}
        sidebarOpen={workspace.sidebarOpen}
        onToggleSidebar={() => workspace.showSidePanel('left', !workspace.sidebarOpen)}
        canBack={shell.canBack}
        canForward={shell.canForward}
        onBack={shell.goBack}
        onForward={shell.goForward}
        title={ports.composer.topBarFileName}
        showFilesPanelToggle={taskSidebar !== null && !taskSidebar.inHeader}
        filesPanelOpen={taskSidebar?.open ?? false}
        onToggleFilesPanel={() => taskSidebar?.toggle()}
        filesPanelLabel="Toggle bot sidebar"
        onMouseDown={onTitleBarMouseDown}
        onDoubleClick={onTitleBarDoubleClick}
      />
      <ConsoleSidebarRegion sidebar={sidebar} />
      <ProjectFlowOverlays
        repositoryFlowError={shell.repositoryFlowError}
        onDismissRepositoryFlowError={() => shell.setRepositoryFlowError(null)}
        onRetryRepositoryFlowError={
          shell.repositoryFlowRetry ?? (shell.repositoryFlowError === 'Project defaults could not be loaded. Try again.'
            ? shell.retryRepositoryDefaults
            : undefined)
        }
        taskWorkspaceError={taskRuntimeState.taskWorkspaceError}
        onDismissTaskWorkspaceError={() => taskRuntimeState.setTaskWorkspaceError(null)}
        repositoryFlowBusy={shell.repositoryFlowBusy}
        repositoryOperation={shell.operation}
        repositoryAction={shell.repositoryAction}
        onCancelOperation={(operationId) => void shell.cancelOperation(operationId)}
        openGitHub={{
          defaultLocation: shell.repositoryDefaultsRoot,
          onClose: () => shell.setRepositoryAction(null),
          onBrowse: shell.browseCloneLocation,
          onStartClone: shell.startClone,
          onCompleted: shell.startNewWorkForImportedRepository,
          completionOperation: shell.operation,
          onCancelCompletion: shell.cancelCurrentOperation,
          onConnectGitHub: () => shell.setRepositoryFlowError('GitHub connection is coming in a follow-up. Clone a public URL for now.'),
        }}
        quickStart={{
          defaultParent: shell.repositoryDefaultsRoot,
          onClose: () => shell.setRepositoryAction(null),
          onBrowse: shell.browseScaffoldParent,
          onStartCreate: shell.startScaffold,
          onCompleted: shell.startNewWorkForImportedRepository,
          completionOperation: shell.operation,
          onCancelCompletion: shell.cancelCurrentOperation,
        }}
        repositories={root.workspace.repositories}
        repositoryDeleteTargetId={root.repositoryDeleteTargetId}
        onDeleteTargetChange={root.setRepositoryDeleteTargetId}
        onDeleteRepository={(repositoryId) => void document.deleteProject(repositoryId)}
      />
      <RepositoryWorktreePicker choice={shell.worktreeChoice} operationActive={shell.operation !== null} />
      <QuitConfirmation
        isOpen={shell.isQuitConfirmOpen}
        onOpenChange={shell.handleQuitConfirmationOpenChange}
        onQuit={shell.confirmQuit}
      />
    </>
  );
}
