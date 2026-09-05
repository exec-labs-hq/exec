/**
 * One authoritative renderer for a workspace tab.
 *
 * Split panes reuse this exact component, so a new tab kind or save path cannot
 * silently work in the primary pane while drifting in the split pane.
 */
import type { HarnessConversationSnapshot } from '../shared/ipc.js';
import type { PlanWorkTask } from '../shared/plan-types.js';
import { HarnessThreadView } from './HarnessThreadView.js';
import { LargeFileView } from './editor/LargeFileView.js';
import { MarkdownDocumentView } from './editor/MarkdownDocumentView.js';
import { CodeEditor } from './editor/CodeEditor.js';
import { DiffView } from './editor/DiffView.js';
import { OutputView } from './editor/OutputView.js';
import { TerminalView } from './editor/TerminalView.js';
import { UnsupportedFileView } from './editor/UnsupportedFileView.js';
import { ReviewFindingView } from './review/ReviewFindingView.js';
import type {
  DiffWorkspaceTab,
  EditWorkspaceTab,
  MarkdownWorkspaceTab,
  ReviewFindingContext,
  WorkspaceTab,
} from './workspace-tabs.js';

export interface WorkspaceOutputOpen {
  blockId: string;
  title: string;
  body: string | null;
  artifactId: string | null;
  mediaType: string | null;
  byteCount: number | null;
}

export function WorkspaceTabContent({
  tab,
  worktreePath,
  bottomInset,
  terminalBottomInset,
  currentTask,
  snapshots,
  resumeState,
  onReconnect,
  onStartNewChat,
  onOpenOutput,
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
  onFixReviewFinding,
  onMinimizeTerminal,
}: {
  tab: WorkspaceTab;
  worktreePath: string | null;
  bottomInset: number;
  terminalBottomInset: number;
  currentTask: PlanWorkTask | null;
  snapshots: Record<string, HarnessConversationSnapshot>;
  resumeState: 'resuming' | 'failed' | undefined;
  onReconnect: (conversationId: string) => Promise<void>;
  onStartNewChat: (harnessId: string, modelId: string | null) => void;
  onOpenOutput: (conversationId: string, output: WorkspaceOutputOpen) => void;
  onConversationStateChange: (conversationId: string, state: string) => void;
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
  onFixReviewFinding: (finding: ReviewFindingContext) => void;
  onMinimizeTerminal: (tabId: string) => void;
}): React.JSX.Element {
  if (tab.kind === 'chat') {
    if (!tab.sessionId) {
      return (
        <div className="flex h-full items-center justify-center text-center">
          <p className="type-caption text-muted-foreground">Choose a coding agent and send a task to start this conversation.</p>
        </div>
      );
    }
    return (
      <HarnessThreadView
        key={tab.sessionId}
        conversationId={tab.sessionId}
        initialSnapshot={snapshots[tab.sessionId]}
        resumeState={resumeState}
        worktreePath={worktreePath}
        bottomInset={bottomInset}
        currentTask={currentTask}
        onViewChanges={onViewChanges}
        onReviewChanges={onReviewChanges}
        onReconnect={() => onReconnect(tab.sessionId!)}
        onStartNewChat={() => {
          if (tab.harnessId) onStartNewChat(tab.harnessId, tab.selectedModelId);
        }}
        onOpenOutput={(output) => onOpenOutput(tab.sessionId!, output)}
        onStateChange={(state) => onConversationStateChange(tab.sessionId!, state)}
      />
    );
  }
  if (tab.kind === 'markdown') {
    return (
      <MarkdownDocumentView
        tab={tab}
        agentOwned={tab.id === agentOwnedDocumentId}
        bottomInset={bottomInset}
        onChange={(content) => onMarkdownChange(tab, content)}
        onSave={(title) => onMarkdownSave(tab.id, title)}
      />
    );
  }
  if (tab.kind === 'edit' && tab.metadata?.mode === 'large-readonly') return <LargeFileView metadata={tab.metadata} />;
  if (tab.kind === 'edit' && tab.metadata && ['metadata-only', 'binary'].includes(tab.metadata.mode)) {
    return <UnsupportedFileView metadata={tab.metadata} />;
  }
  if (tab.kind === 'edit') {
    return (
      <CodeEditor
        tab={tab}
        worktreePath={worktreePath}
        bottomInset={bottomInset}
        onDiagnosticsChange={(hasErrors) => onEditDiagnosticsChange(tab, hasErrors)}
        onChange={(content) => onEditChange(tab, content)}
        onSave={() => onEditSave(tab)}
      />
    );
  }
  if (tab.kind === 'review-finding') {
    return <ReviewFindingView tab={tab} onFix={() => onFixReviewFinding(tab.finding)} bottomInset={bottomInset} />;
  }
  if (tab.kind === 'output') return <OutputView tab={tab} bottomInset={bottomInset} />;
  if (tab.kind === 'terminal') {
    return (
      <TerminalView
        slotId={tab.slotId}
        title={tab.title}
        threadId={tab.threadId}
        cwd={tab.cwd}
        bottomInset={terminalBottomInset}
        onMinimize={() => onMinimizeTerminal(tab.id)}
      />
    );
  }
  return (
    <DiffView
      tab={tab}
      bottomInset={bottomInset}
      onModeChange={(mode) => onDiffModeChange(tab, mode)}
      onChange={(content) => onDiffChange(tab, content)}
      onSave={() => onDiffSave(tab)}
      onFixReviewFinding={onFixReviewFinding}
    />
  );
}
