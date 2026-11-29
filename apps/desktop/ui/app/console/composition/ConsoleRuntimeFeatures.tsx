import { useRef, useState } from 'react';
import { useConsoleDocumentTitle } from '../shell/useConsoleDocumentTitle.js';
import { useConsoleGridChrome } from '../shell/useConsoleGridChrome.js';
import { useFeatureUsageMetric } from '../lifecycle/useFeatureUsageMetric.js';
import { useTitleBarInteractions } from '../shell/useTitleBarInteractions.js';
import { useTerminalTabCommands } from '../../../features/terminal/public.js';
import { MarkdownLinkProvider } from '../../../features/workspace/public.js';
import { rememberLastChatAgent } from '../../../features/agents/public.js';
import { rememberLastPersonalBot } from '../../../features/voice/public.js';
import { OnboardingGate } from '../../../features/onboarding/public.js';
import { showErrorToast } from '../../../components/toast.js';
import { BotCreationProvider, CLOSED_PANEL_PRESENTATION, type TaskPanelPresentation } from '../../../features/tasks/public.js';
import { ConsoleAppLayout } from './ConsoleAppLayout.js';
import type { ConsoleCompositionPorts } from './model/ports.js';
import { useTaskAskAbout } from './runtime/useTaskAskAbout.js';
import { useLiveTaskChatRenderer } from './render/useLiveTaskChatRenderer.js';
import { useWorkspaceTabContentRenderer } from './render/useWorkspaceTabContentRenderer.js';
import { useWorkspaceTabStripRenderer } from './render/useWorkspaceTabStripRenderer.js';
import { useConsoleCanvasComposer } from './runtime/useConsoleCanvasComposer.js';
import { useConsoleLibrary } from './runtime/useConsoleLibrary.js';
import { useConsoleComposerRuntime } from './runtime/useConsoleComposerRuntime.js';
import { useConsoleConversationCore } from './runtime/useConsoleConversationCore.js';
import { useConsoleConversationLifecycle } from './runtime/useConsoleConversationLifecycle.js';
import { useConsoleDocumentRuntime } from './runtime/useConsoleDocumentRuntime.js';
import { useConsoleHomeFlows } from './runtime/useConsoleHomeFlows.js';
import { usePlansAssembly } from './runtime/usePlansAssembly.js';
import { useConsoleReviewLauncher } from './runtime/useConsoleReviewLauncher.js';
import type { useConsoleRootState } from './runtime/useConsoleRootState.js';
import type { useConsoleShellRuntime } from './runtime/useConsoleShellRuntime.js';
import { useConsoleWorkspaceCommands } from './runtime/useConsoleWorkspaceCommands.js';
import type { useConsoleWorkspaceRuntime } from './runtime/useConsoleWorkspaceRuntime.js';

interface ConsoleRuntimeFeaturesProps {
  root: ReturnType<typeof useConsoleRootState>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}

/** Assembles final feature hooks and render regions. Feature state stays at its owner. */
export function ConsoleRuntimeFeatures({ root, shell, workspace }: ConsoleRuntimeFeaturesProps): React.JSX.Element {
  const accountId = root.currentUser?.id ?? null;
  const currentAccount = useRef(accountId);
  currentAccount.current = accountId;
  const terminal = useTerminalTabCommands({
    activeThread: workspace.activeThread,
    stageWorkspaceTabsForThread: workspace.stageWorkspaceTabsForThread,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabs: workspace.workspaceTabs,
  });
  const home = useConsoleHomeFlows({
    userId: root.currentUser?.id ?? null,
    navigationKey: JSON.stringify([root.route, workspace.activeThreadId]),
    feedback: { busy: shell.repositoryFlowBusy, setBusy: shell.setRepositoryFlowBusy, setError: shell.setRepositoryFlowError },
    home: { seedPendingComposerDraft: root.homeDraft.seedPendingComposerDraft },
    navigation: { openThreadWorkspace: workspace.openThreadWorkspace, resolveRepositoryWorktree: shell.resolveRepositoryWorktree },
    readyByConversation: root.harnessReadyByConversation,
    tabs: { setCurrent: workspace.setWorkspaceTabs },
    terminal: { openFreshTerminalAgentTab: terminal.openFreshTerminalAgentTab },
    workspace: { setValue: root.setWorkspace },
  });
  const plans = usePlansAssembly({ root, workspace, captureExplicitThreadAction: shell.captureExplicitThreadAction });
  const conversation = useConsoleConversationCore({ root, shell, workspace });
  const lifecycle = useConsoleConversationLifecycle({ conversation, root, shell, workspace });
  const workspaceCommands = useConsoleWorkspaceCommands({ conversation, root, shell, terminal, workspace });
  const composer = useConsoleComposerRuntime({
    terminalDelivery: workspaceCommands.prefillTerminalAgentPrompt,
    conversation,
    openTaskConversation: lifecycle.openTaskConversation,
    root,
    shell,
    workspace,
  });
  const review = useConsoleReviewLauncher({ composer, root, terminal, workspace });
  const library = useConsoleLibrary({ root, shell, workspace, commands: workspaceCommands, conversation });
  useConsoleDocumentTitle(composer.topBarFileName);
  useFeatureUsageMetric(root.route, workspace.workspaceTabs, workspace.splitWorkspaceTab);
  const document = useConsoleDocumentRuntime({
    composer,
    conversation,
    root,
    shell,
    workspace,
    workspaceCommands,
  });
  const canvasComposer = useConsoleCanvasComposer({
    promptCanvas: conversation.promptCanvas,
    contextItems: conversation.contextItems,
    onRemoveContextItem: conversation.onRemoveContextItem,
    onContextConsumed: conversation.onContextConsumed,
    pinCanvas: conversation.pinCanvas,
    releaseCanvasPin: conversation.releaseCanvasPin,
    requestFocus: () => conversation.setWorkspaceComposerFocusRequest((count: number) => count + 1),
    postDraft: conversation.postComposerDraftRequest,
  });
  const renderWorkspaceTabContent = useWorkspaceTabContentRenderer({
    canvasComposer,
    composer,
    conversation,
    document,
    root,
    review,
    shell,
    workspace,
    workspaceCommands,
  });
  const renderWorkspaceTabStrip = useWorkspaceTabStripRenderer({
    runExplicitThreadAction: shell.runExplicitThreadAction,
    conversation,
    document,
    terminal,
    workspace,
    workspaceCommands,
    root,
  });
  const [taskPanel, setTaskPanel] = useState<TaskPanelPresentation>(CLOSED_PANEL_PRESENTATION);
  const liveTask = root.routeState.isLive && root.taskRuntimeState.activeTaskConversationId !== null;
  useConsoleGridChrome({
    activeThreadId: workspace.activeThreadId,
    hasTabs: workspace.workspaceTabs.tabs.length > 0,
    rightPanel: workspace.rightPanel,
    leftRailWidth: workspace.leftRailWidth,
    rightRailWidth: workspace.rightRailWidth,
    route: root.route,
    sidebarOpen: workspace.sidebarOpen,
    // A bot chat keeps the full title strip only while the title bar must carry its sidebar toggle.
    taskActive: liveTask && !taskPanel.sidebar?.inHeader,
    botHeader: liveTask && taskPanel.sidebar?.inHeader === true,
    fullscreen: workspace.isFullscreen,
  });
  const [revealTasksRequest, setRevealTasksRequest] = useState(0);
  const askAbout = useTaskAskAbout(root.taskRuntimeState.activeTaskConversationId);
  const renderLiveTaskChat = useLiveTaskChatRenderer({
    conversation, review, root, workspace, shell, workspaceCommands, onTaskPanelPresentation: setTaskPanel, askAbout,
    onTalkToBot: root.voiceInputEnabled ? (conversationId) => {
      if (!accountId || currentAccount.current !== accountId
        || root.taskRuntimeState.activeTaskConversationRef.current !== conversationId) return;
      composer.voiceDestination.chooseDestination({ kind: 'tasks', conversationId });
      if (!root.voice.status.live) {
        void root.voice.actions.start().catch(() => {
          showErrorToast("Couldn't start voice for this bot. Try again.", 'voice:talk-to-bot');
        });
      }
    } : undefined,
    onReturnToBot: () => {
      workspace.showSidePanel('left', true);
      setRevealTasksRequest((count) => count + 1);
    },
  });
  const { handleTitleBarDoubleClick, handleTitleBarMouseDown } = useTitleBarInteractions();
  const ports: ConsoleCompositionPorts = {
    canvasComposer,
    composer,
    conversation,
    document,
    home,
    lifecycle,
    library,
    plans,
    taskPanel,
    askAbout,
    revealTasksRequest,
    render: { renderLiveTaskChat, renderWorkspaceTabContent, renderWorkspaceTabStrip },
    review,
    root,
    shell,
    terminal,
    workspace,
    workspaceCommands,
  };
  return (
    <BotCreationProvider accountId={accountId}
      agent={root.homeDraft.homeAgent.harnessId ? { harnessId: root.homeDraft.homeAgent.harnessId, modelId: root.homeDraft.homeAgent.modelId } : null}
      onCreated={(identity, origin) => {
        rememberLastPersonalBot(accountId, identity.conversationId);
        rememberLastChatAgent(identity.harnessId, identity.modelId);
        void root.taskRuntimeState.refreshTasks(() => currentAccount.current === accountId);
        if (origin === 'voice') composer.voiceDestination.chooseDestination({ kind: 'tasks', conversationId: identity.conversationId });
        void lifecycle.openTaskConversation(identity.conversationId).then(outcome => {
          if (outcome === 'opened' && origin === 'composer' && currentAccount.current === accountId) {
            composer.promptDestination.created(identity.conversationId);
          }
        });
      }}>
    <MarkdownLinkProvider value={workspaceCommands.openBrowserUrl}>
      <ConsoleAppLayout
        ports={ports}
        onTitleBarDoubleClick={handleTitleBarDoubleClick}
        onTitleBarMouseDown={handleTitleBarMouseDown}
      />
      {review.modal}
      {/* The bot made during onboarding becomes where voice goes and shows in the sidebar, without opening its chat over the tour. */}
      <OnboardingGate onBotCreated={(identity) => {
        rememberLastPersonalBot(accountId, identity.conversationId);
        void root.taskRuntimeState.refreshTasks(() => currentAccount.current === accountId);
        composer.voiceDestination.chooseDestination({ kind: 'tasks', conversationId: identity.conversationId });
      }} />
    </MarkdownLinkProvider>
    </BotCreationProvider>
  );
}
