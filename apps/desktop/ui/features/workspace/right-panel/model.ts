import type { AgentSessionReason, AgentSessionSummary } from '../../../entities/agent-session/model/contracts.js';
import type { ChangeEntry, FileNode } from '../../../entities/workspace/model/files.js';
import type { Repository, Thread } from '../../../entities/workspace/model/workspace.js';
import type { UnsavedWorkspaceChange } from '../../../entities/workspace-tab/model/state.js';

/** Temporary compatibility contract for the existing Console right-rail mount. */
export interface RightPanelProps {
  rootPath: string | null;
  repository: Repository | null;
  thread: Thread | null;
  changesVersion: number;
  /** Bumped only when file names or membership change, never ordinary saves. */
  filesVersion: number;
  /** One-shot request from the completion card to reveal the Git Changes tab. */
  gitChangesRequest?: number;
  unsavedChanges: UnsavedWorkspaceChange[];
  activeFilePath?: string;
  onOpenFile: (file: FileNode, options?: { split?: 'left' | 'right' }) => void;
  onWorkspaceEntryRenamed?: (fromPath: string, entry: FileNode) => void;
  onWorkspaceEntryTrashed?: (path: string) => void;
  onWorkspaceFilesChanged?: () => void;
  getWorkspaceEntryStatus?: (path: string) => { dirtyCount: number; agentIsEditing: boolean };
  onOpenChange: (change: ChangeEntry) => void;
  onRequestReview: () => void;
  /** Open a repository-relative file of this workspace in the center pane; false when it is gone. */
  onOpenWorkspacePath: (relativePath: string) => Promise<boolean>;
  onOpenUnsavedChange: (change: UnsavedWorkspaceChange) => void;
  /** Called with a new panel width (px) while the left-edge handle is dragged. */
  width: number;
  onResizeWidth: (width: number) => void;
  activeConversationId?: string | null;
  onNewConversation: () => void;
  onResumeAgentSession: (session: AgentSessionSummary, repositoryId?: string | null) => Promise<AgentSessionReason | null>;
  onContinueAgentSession: (session: AgentSessionSummary, destinationAgentId: string, repositoryId?: string | null) => Promise<AgentSessionReason | null>;
  onManageAgents: () => void;
  onOpenTerminal: (cwd: string) => void;
  /** Control pinned to the header's top-right corner, such as the panel's own toggle. */
  headerAction?: React.ReactNode;
}
