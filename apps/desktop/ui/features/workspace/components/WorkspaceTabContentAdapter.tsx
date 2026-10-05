/**
 * One authoritative renderer for a workspace tab.
 *
 * Split panes reuse this exact component, so a new tab kind or save path cannot
 * silently work in the primary pane while drifting in the split pane.
 */
import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import { HarnessThreadView, type WorkspaceFileLinkPort } from '../../conversations/transcript/public.js';
import { LargeFileView } from '../documents/large-file/public.js';
import { MarkdownDocumentView } from '../documents/markdown/public.js';
import { CodeEditor } from '../documents/code/public.js';
import { OutputView } from '../documents/output/public.js';
import { DocumentView } from '../documents/reader/public.js';
import { DiffView } from '../diffs/public.js';
import { GoalTabPage } from '../../goals/public.js';
import { TerminalView, type TerminalPromptAgent } from '../../terminal/public.js';
import { BrowserView } from '../browser/public.js';
import { ComputerView } from '../computer/public.js';
import type {
  DiffWorkspaceTab,
  EditWorkspaceTab,
  GoalTabView,
  MarkdownWorkspaceTab,
} from '../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';

export interface WorkspaceOutputOpen {
  blockId: string;
  title: string;
  body: string | null;
  artifactId: string | null;
  mediaType: string | null;
  byteCount: number | null;
}

export interface WorkspaceTabContentAdapterProps {
  tab: WorkspaceTab;
  worktreePath: string | null;
  bottomInset: number;
  snapshots: Record<string, HarnessConversationSnapshot>;
  resumeState: 'resuming' | 'failed' | undefined;
  onReconnect: (conversationId: string) => Promise<void>;
  onStartNewChat: (harnessId: string, modelId: string | null) => void;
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
  onNavigate: (target: string) => void;
  onGoalViewChange: (tabId: string, view: GoalTabView) => void;
  onBrowserPageChange?: (tabId: string, page: { url: string; title: string }) => void;
  onOpenBrowserUrl?: (url: string) => void;
  onForkToManaged?: (harnessId: string, displayName: string) => void;
  onForkToTerminal?: (agent: TerminalPromptAgent) => void;
}

export function WorkspaceTabContentAdapter({
  tab,
  worktreePath,
  bottomInset,
  snapshots,
  resumeState,
  onReconnect,
  onStartNewChat,
  onOpenOutput,
  workspaceFileLinks,
  onConversationStateChange,
  onViewChanges,
  onReviewChanges,
  agentOwnedDocumentId,
  onMarkdownChange,
  onMarkdownSave,
  onEditDiagnosticsChange,
  onEditChange,
  onEditSave,
  onDiffModeChange,
  onDiffChange,
  onDiffSave,
  onCloseTerminal,
  onSnapshotLoaded,
  onNavigate,
  onGoalViewChange,
  onBrowserPageChange,
  onOpenBrowserUrl,
  onForkToManaged,
  onForkToTerminal,
}: WorkspaceTabContentAdapterProps): React.JSX.Element {
  if (tab.kind === 'goal') {
    return (
      <GoalTabPage
        key={tab.goalId}
        goalId={tab.goalId}
        initialView={tab.view}
        onViewChange={(view) => onGoalViewChange(tab.id, view)}
      />
    );
  }
  if (tab.kind === 'chat') {
    if (!tab.sessionId) {
      return <div className="flex h-full items-center justify-center text-center"><p className="type-caption text-muted-foreground">Choose a coding agent and send a task to start this conversation.</p></div>;
    }
    return (
      <HarnessThreadView
        key={tab.sessionId}
        conversationId={tab.sessionId}
        initialSnapshot={snapshots[tab.sessionId]}
        resumeState={resumeState}
        worktreePath={worktreePath}
        bottomInset={bottomInset}
        onViewChanges={onViewChanges}
        onReviewChanges={onReviewChanges}
        onReconnect={() => onReconnect(tab.sessionId!)}
        onStartNewChat={() => { if (tab.harnessId) onStartNewChat(tab.harnessId, tab.selectedModelId); }}
        onOpenOutput={(output) => onOpenOutput(tab.sessionId!, output)}
        workspaceFileLinks={workspaceFileLinks}
        onStateChange={(state) => onConversationStateChange(tab.sessionId!, state)}
        onSnapshotLoaded={(snapshot) => onSnapshotLoaded?.(tab.sessionId!, snapshot)}
        onForkToManaged={onForkToManaged}
        onForkToTerminal={onForkToTerminal}
      />
    );
  }
  if (tab.kind === 'markdown') {
    return <MarkdownDocumentView key={tab.id} tab={tab} agentOwned={tab.id === agentOwnedDocumentId} bottomInset={bottomInset} onChange={(content) => onMarkdownChange(tab, content)} onSave={(title) => onMarkdownSave(tab.id, title)} />;
  }
  if (tab.kind === 'edit' && tab.metadata?.mode === 'large-readonly') return <LargeFileView metadata={tab.metadata} />;
  // A file that cannot be edited as text is not a dead end. It is a document:
  // classified from its bytes and either rendered, or explained in one sentence
  // with a way forward. See editor/document/.
  //
  // Two different reasons arrive here. `binary` means the bytes are not text,
  // which is every PDF, image and Office file. `metadata-only` means the bytes
  // are text but there are too many of them, which is a size problem wearing a
  // format problem's clothing, so it is flagged rather than left to be guessed
  // at from the extension.
  if (tab.kind === 'edit' && tab.metadata && ['metadata-only', 'binary'].includes(tab.metadata.mode)) {
    return <DocumentView key={tab.metadata.path} path={tab.metadata.path} oversizeText={tab.metadata.mode === 'metadata-only'} />;
  }
  if (tab.kind === 'edit') {
    return <CodeEditor tab={tab} worktreePath={worktreePath} bottomInset={bottomInset} onDiagnosticsChange={(hasErrors) => onEditDiagnosticsChange(tab, hasErrors)} onChange={(content) => onEditChange(tab, content)} onSave={() => onEditSave(tab)} />;
  }
  if (tab.kind === 'output') return <OutputView tab={tab} bottomInset={bottomInset} />;
  if (tab.kind === 'browser') {
    return (
      <BrowserView
        key={tab.id}
        tab={tab}
        onOpenSettings={() => onNavigate('settings:browser')}
        onNewProfile={() => onNavigate('settings:browser:import')}
        onPageChange={(page) => onBrowserPageChange?.(tab.id, page)}
      />
    );
  }
  if (tab.kind === 'computer') return <ComputerView key={tab.id} tab={tab} />;
  if (tab.kind === 'terminal') {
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
        onClose={() => onCloseTerminal(tab.id)}
        onOpenBrowserUrl={onOpenBrowserUrl ?? workspaceFileLinks?.openBrowserUrl}
      />
    );
  }
  return <DiffView tab={tab} bottomInset={bottomInset} onModeChange={(mode) => onDiffModeChange(tab, mode)} onChange={(content) => onDiffChange(tab, content)} onSave={() => onDiffSave(tab)} />;
}
