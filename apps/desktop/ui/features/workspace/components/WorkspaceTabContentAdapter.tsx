import type { OutputOpenRequest } from '../../../entities/workspace-tab/model/output-content.js';
/**
 * One authoritative renderer for a workspace tab.
 *
 * Split panes reuse this exact component, so a new tab kind or save path cannot
 * silently work in the primary pane while drifting in the split pane.
 */
import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import { ConversationWelcome, HarnessThreadView, type WorkspaceFileLinkPort } from '../../conversations/transcript/public.js';
import { surfaceBottomInset } from '../../conversations/public.js';
import { TerminalView, type TerminalArtifactsPort, type TerminalPromptAgent } from '../../terminal/public.js';
import type { CanvasViewProps, EditorViewProps } from '../../studio/public.js';
import { WorkspaceResourceContentAdapter, isWorkspaceResourceTab } from './WorkspaceResourceContentAdapter.js';
import { ManagedWorkerState } from '../../orchestration/public.js';
import type {
  DiffWorkspaceTab,
  EditWorkspaceTab,
  MarkdownWorkspaceTab,
} from '../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';

export type WorkspaceOutputOpen = OutputOpenRequest;

export interface WorkspaceTabContentAdapterProps {
  documentResult?: import('../documents/agent/model/contracts.js').DocumentAgentResult;
  tab: WorkspaceTab;
  isVisible?: boolean;
  worktreePath: string | null;
  bottomInset: number;
  snapshots: Record<string, HarnessConversationSnapshot>;
  resumeState: 'resuming' | 'failed' | undefined;
  onReconnect: (conversationId: string) => Promise<void>;
  onStartNewChat: (harnessId: string, modelId: string | null) => void;
  onCloseConversation?: (tabId: string) => void;
  onOpenConversation?: (conversationId: string) => void;
  onCompose?: (prompt: string) => void;
  /** Sends text as the person's next message, for the interactive views an agent writes into a chat. */
  onSendMessage?: (text: string) => void;
  onOpenOutput: (conversationId: string, output: WorkspaceOutputOpen) => void;
  workspaceFileLinks?: WorkspaceFileLinkPort;
  onConversationStateChange: (conversationId: string, state: string) => void;
  onSnapshotLoaded?: (conversationId: string, snapshot: HarnessConversationSnapshot) => void;
  onViewChanges: () => void;
  onReviewChanges: () => void;
  /** The one document an agent turn currently owns, if any. */
  agentOwnedDocumentId: string | null;
  onMarkdownChange: (tab: MarkdownWorkspaceTab, content: string) => void;
  onMarkdownSave: (tabId: string, title: string) => Promise<void>;
  onEditDiagnosticsChange: (tab: EditWorkspaceTab, hasErrors: boolean) => void;
  onEditChange: (tab: EditWorkspaceTab, content: string) => void;
  onEditSave: (tab: EditWorkspaceTab) => Promise<void>;
  onDiffModeChange: (tab: DiffWorkspaceTab, mode: 'diff' | 'edit') => void;
  onDiffChange: (tab: DiffWorkspaceTab, content: string) => void;
  onDiffSave: (tab: DiffWorkspaceTab) => Promise<void>;
  /** Close a terminal tab. The right-rail strip it used to minimise into is gone. */
  onCloseTerminal: (tabId: string) => void;
  terminalArtifacts?: TerminalArtifactsPort | null;
  onActivateCanvas?: (tabId: string) => void;
  onCloseCanvas?: (tabId: string) => void;
  onPopOutCanvas?: (tabId: string) => void;
  onReturnCanvas?: (tabId: string) => void;
  onIsCanvasFocused?: (tabId: string) => boolean;
  onCanvasFocusPrompt?: CanvasViewProps['onFocusPrompt'];
  onOpenCanvas?: CanvasViewProps['onOpenCanvas'];
  editorPreview?: EditorViewProps['preview'];
  onOpenArtifact?: (slug: string, artifactId?: string, draft?: boolean) => Promise<string | null>;
  onRenameArtifact?: (tabId: string, title: string) => Promise<void>;
  onSaveArtifactDraft?: (tabId: string, title?: string) => Promise<unknown>;
  onDuplicateArtifact?: (tabId: string) => Promise<void>;
  onSelectArtifactVersion?: (tabId: string, versionId: string | null) => void;
  onRestoreArtifactVersion?: (tabId: string, versionId: string) => Promise<void>;
  onNavigate: (target: string) => void;
  onBrowserPageChange?: (tabId: string, page: { url: string; title: string }) => void;
  onOpenBrowserUrl?: (url: string) => void;
  onForkToManaged?: (harnessId: string, displayName: string) => void;
  onForkToTerminal?: (agent: TerminalPromptAgent) => void;
}

export function WorkspaceTabContentAdapter({
  tab,
  isVisible = true,
  worktreePath,
  bottomInset,
  snapshots,
  resumeState,
  onReconnect,
  onStartNewChat,
  onCloseConversation,
  onOpenConversation,
  onCompose,
  onSendMessage,
  onOpenOutput,
  workspaceFileLinks,
  onConversationStateChange,
  onViewChanges,
  onReviewChanges,
  agentOwnedDocumentId,
  documentResult,
  onMarkdownChange,
  onMarkdownSave,
  onEditDiagnosticsChange,
  onEditChange,
  onEditSave,
  onDiffModeChange,
  onDiffChange,
  onDiffSave,
  onCloseTerminal,
  terminalArtifacts,
  onActivateCanvas,
  onCloseCanvas,
  onPopOutCanvas,
  onReturnCanvas,
  onIsCanvasFocused,
  onCanvasFocusPrompt,
  onOpenCanvas,
  editorPreview,
  onOpenArtifact,
  onRenameArtifact,
  onSaveArtifactDraft,
  onDuplicateArtifact,
  onSelectArtifactVersion,
  onRestoreArtifactVersion,
  onSnapshotLoaded,
  onNavigate,
  onBrowserPageChange,
  onOpenBrowserUrl,
  onForkToManaged,
  onForkToTerminal,
}: WorkspaceTabContentAdapterProps): React.JSX.Element {
  if (tab.kind === 'chat') {
    if (!tab.sessionId && tab.delegation) {
      return <ManagedWorkerState tab={tab} onClose={onCloseConversation ? () => onCloseConversation(tab.id) : undefined} onOpenConversation={onOpenConversation} />;
    }
    if (!tab.sessionId) {
      return (
        <div className="flex h-full min-h-0 min-w-0 overflow-y-auto bg-background surface-stage px-6" style={{ paddingBottom: surfaceBottomInset(bottomInset) }}>
          <ConversationWelcome onCompose={onCompose} />
        </div>
      );
    }
    return (
      <HarnessThreadView
        key={tab.sessionId}
        conversationId={tab.sessionId}
        onCompose={onCompose}
        onSendMessage={onSendMessage}
        initialSnapshot={snapshots[tab.sessionId]}
        resumeState={resumeState}
        worktreePath={worktreePath}
        bottomInset={bottomInset}
        onViewChanges={onViewChanges}
        onReviewChanges={onReviewChanges}
        onReconnect={() => onReconnect(tab.sessionId!)}
        onStartNewChat={() => { if (tab.harnessId) onStartNewChat(tab.harnessId, tab.selectedModelId); }}
        onCloseConversation={onCloseConversation ? () => onCloseConversation(tab.id) : undefined}
        onOpenOutput={(output) => onOpenOutput(tab.sessionId!, output)}
        workspaceFileLinks={workspaceFileLinks}
        onStateChange={(state) => onConversationStateChange(tab.sessionId!, state)}
        onSnapshotLoaded={(snapshot) => onSnapshotLoaded?.(tab.sessionId!, snapshot)}
        onForkToManaged={onForkToManaged}
        onForkToTerminal={onForkToTerminal}
      />
    );
  }
  if (isWorkspaceResourceTab(tab)) {
    return <WorkspaceResourceContentAdapter {...{ tab, isVisible, worktreePath, bottomInset, documentResult, agentOwnedDocumentId, workspaceFileLinks, onCompose,
      onMarkdownChange, onMarkdownSave, onEditDiagnosticsChange, onEditChange, onEditSave, onDiffModeChange, onDiffChange, onDiffSave,
      onActivateCanvas, onCloseCanvas, onPopOutCanvas, onReturnCanvas, onIsCanvasFocused, onCanvasFocusPrompt, onOpenCanvas, editorPreview,
      onOpenArtifact, onRenameArtifact, onSaveArtifactDraft, onDuplicateArtifact, onSelectArtifactVersion, onRestoreArtifactVersion,
      onNavigate, onBrowserPageChange, onOpenBrowserUrl }} />;
  }
  // Chat and resource tabs returned above; terminal is the last kind.
  return (
    <TerminalView
      key={tab.id}
      slotId={tab.slotId}
      title={tab.title}
      threadId={tab.threadId}
      cwd={tab.cwd}
      launch={tab.launch}
      workerOutcome={tab.workerOutcome}
      pausedByArchive={tab.pausedByArchive}
      artifacts={terminalArtifacts}
      onClose={() => onCloseTerminal(tab.id)}
      onOpenBrowserUrl={onOpenBrowserUrl ?? workspaceFileLinks?.openBrowserUrl}
    />
  );
}
