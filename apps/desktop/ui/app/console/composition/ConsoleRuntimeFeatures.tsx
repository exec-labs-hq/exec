import { useConsoleDocumentTitle } from '../shell/useConsoleDocumentTitle.js';
import { useTitleBarInteractions } from '../shell/useTitleBarInteractions.js';
import { useTerminalTabCommands } from '../../../features/terminal/public.js';
import { ConsoleAppLayout } from './ConsoleAppLayout.js';
import type { ConsoleCompositionPorts } from './model/ports.js';
import { useLiveTaskChatRenderer } from './render/useLiveTaskChatRenderer.js';
import { useWorkspaceTabContentRenderer } from './render/useWorkspaceTabContentRenderer.js';
import { useWorkspaceTabStripRenderer } from './render/useWorkspaceTabStripRenderer.js';
import { useConsoleComposerRuntime } from './runtime/useConsoleComposerRuntime.js';
import { useConsoleConversationCore } from './runtime/useConsoleConversationCore.js';
import { useConsoleConversationLifecycle } from './runtime/useConsoleConversationLifecycle.js';
import { useConsoleDocumentRuntime } from './runtime/useConsoleDocumentRuntime.js';
import { useConsoleHomeFlows } from './runtime/useConsoleHomeFlows.js';
import { useConsoleGoalAssembly } from './runtime/useConsoleGoalAssembly.js';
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
  const terminal = useTerminalTabCommands({
    activeThread: workspace.activeThread,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabs: workspace.workspaceTabs,
  });
  const home = useConsoleHomeFlows({
    feedback: { busy: shell.repositoryFlowBusy, setBusy: shell.setRepositoryFlowBusy, setError: shell.setRepositoryFlowError },
    home: { seedPendingComposerDraft: root.homeDraft.seedPendingComposerDraft },
    navigation: { openThreadWorkspace: workspace.openThreadWorkspace },
    operations: { runOperation: shell.runOperation },
    readyByConversation: root.harnessReadyByConversation,
    tabs: { setCurrent: workspace.setWorkspaceTabs },
    terminal: { openTerminalAgentTab: terminal.openTerminalAgentTab },
    workspace: { setValue: root.setWorkspace },
  });
  const goals = useConsoleGoalAssembly({ root, shell, workspace });
  const conversation = useConsoleConversationCore({ root, shell, workspace });
  const lifecycle = useConsoleConversationLifecycle({ conversation, root, shell, workspace });
  const composer = useConsoleComposerRuntime({ conversation, root, shell, workspace });
  const review = useConsoleReviewLauncher({ composer, root, terminal, workspace });
  const workspaceCommands = useConsoleWorkspaceCommands({
    conversation,
    root,
    shell,
    terminal,
    workspace,
  });
  useConsoleDocumentTitle(composer.topBarFileName);
  const document = useConsoleDocumentRuntime({
    composer,
    conversation,
    root,
    shell,
    workspace,
    workspaceCommands,
  });
  const renderWorkspaceTabContent = useWorkspaceTabContentRenderer({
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
    conversation,
    document,
    terminal,
    workspace,
    workspaceCommands,
    root,
  });
  const renderLiveTaskChat = useLiveTaskChatRenderer({ conversation, review, root, workspace });
  const { handleTitleBarDoubleClick, handleTitleBarMouseDown } = useTitleBarInteractions();
  const ports: ConsoleCompositionPorts = {
    composer,
    conversation,
    document,
    home,
    lifecycle,
    goals,
    render: { renderLiveTaskChat, renderWorkspaceTabContent, renderWorkspaceTabStrip },
    review,
    root,
    shell,
    terminal,
    workspace,
    workspaceCommands,
  };
  return (
    <>
      <ConsoleAppLayout
        ports={ports}
        onTitleBarDoubleClick={handleTitleBarDoubleClick}
        onTitleBarMouseDown={handleTitleBarMouseDown}
      />
      {review.modal}
    </>
  );
}
