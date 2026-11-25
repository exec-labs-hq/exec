import { loopRunRoute } from '../../../features/loops/public.js';
import { countWorkingAgents } from '../../../features/resources/public.js';
import { ConsoleSidebarRegion } from '../shell/ConsoleSidebarRegion.js';
import { ConsoleTitleBar } from '../shell/ConsoleTitleBar.js';
import type { ComponentProps } from 'react';
import { QuitConfirmation } from '../shell/QuitConfirmation.js';
import { showErrorToast } from '../../../components/toast.js';
import { ProjectFlowOverlays, RepositoryWorktreePicker } from '../../../features/projects/public.js';
import { settingsTabForRoute } from '../../../features/settings/public.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

interface ConsoleShellRegionProps {
  onTitleBarDoubleClick: ComponentProps<typeof ConsoleTitleBar>['onDoubleClick'];
  onTitleBarMouseDown: ComponentProps<typeof ConsoleTitleBar>['onMouseDown'];
  ports: ConsoleCompositionPorts;
}

/** Renders the Console shell controls and overlays from explicit runtime ports. */
export function ConsoleShellRegion({ onTitleBarDoubleClick, onTitleBarMouseDown, ports }: ConsoleShellRegionProps): React.JSX.Element {
  const { root, shell, workspace, lifecycle, document } = ports;
  const { route, routeState, themeMode, toggleTheme, taskRuntimeState } = root;
  // A personal task has its own sidebar, so the title bar's right toggle drives it instead of the project's file rail.
  const taskSidebar = routeState.isLive ? ports.taskPanel.sidebar : null;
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
        showFilesPanelToggle={taskSidebar !== null || (routeState.isLive && workspace.activeThread !== null)}
        filesPanelOpen={taskSidebar ? taskSidebar.open : workspace.showRight}
        onToggleFilesPanel={taskSidebar ? taskSidebar.toggle : () => workspace.showSidePanel('right', !workspace.rightPanel)}
        filesPanelLabel={taskSidebar ? 'Toggle bot sidebar' : 'Toggle files panel'}
        workingAgents={countWorkingAgents(root.harnessConversationStates)}
        notificationsActive={route === 'notifications'
          || (routeState.isSettingsRoute && settingsTabForRoute(route) === 'notifications')}
        onOpenNotifications={() => (
          routeState.isSettingsRoute && settingsTabForRoute(route) === 'notifications'
            ? shell.closeSettings()
            : shell.navigate('settings:notifications')
        )}
        themeMode={themeMode}
        onToggleTheme={toggleTheme}
        usageActive={route === 'settings:usage'}
        onOpenUsage={() => shell.navigate('settings:usage')}
        settingsActive={routeState.isSettingsRoute}
        onToggleSettings={() => (routeState.isSettingsRoute ? shell.closeSettings() : shell.navigate('settings'))}
        onToggleVoice={root.voiceInputEnabled ? () => {
          void root.voice.actions.toggle().catch(() => {
            showErrorToast("Couldn't start voice. Check permissions or network and try again.", 'voice:toggle');
          });
        } : undefined}
        voiceLive={root.voice.status.live}
        onMouseDown={onTitleBarMouseDown}
        onDoubleClick={onTitleBarDoubleClick}
      />
      <ConsoleSidebarRegion sidebar={{
        accountId: root.currentUser?.id ?? null,
        onBotIdentitySaved: () => { void taskRuntimeState.refreshTasks(); },
        workspace: root.workspace,
        activeThreadId: workspace.activeThreadId,
        selectedRepositoryId: root.homeDraft.homeRepositoryId,
        activeTaskConversationId: taskRuntimeState.activeTaskConversationId,
        activePage: routeState.isLive ? '' : route,
        collapsed: !workspace.sidebarOpen,
        onExpand: () => workspace.showSidePanel('left', true),
        width: workspace.sidebarWidth,
        onResizeWidth: workspace.setSidebarWidth,
        onNavigate: shell.navigateExplicitly,
        onRepositoryAction: shell.handleRepositoryAction,
        onStartRepositoryWork: (repositoryId) => {
          root.homeDraft.prepareRepositoryWork(repositoryId);
          shell.navigate('home');
        },
        onRemoveThread: (threadId) => void document.archiveThread(threadId),
        onDeleteRepository: root.setRepositoryDeleteTargetId,
        taskState: taskRuntimeState.taskState,
        onOpenTask: lifecycle.openTaskConversation,
        onArchiveTask: lifecycle.archiveTask,
        onLoadMoreTasks: () => void taskRuntimeState.loadMoreTasks(),
        onOpenLoopRun: (loopId, runId) => shell.navigate(loopRunRoute(loopId, runId)),
        onOpenOrchestrationConversation: (threadId, conversationId) => {
          void shell.runExplicitThreadAction(threadId, () => ports.workspaceCommands.openThreadConversation(threadId, conversationId));
        },
      }} />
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
