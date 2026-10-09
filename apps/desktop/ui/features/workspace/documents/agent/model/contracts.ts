import type { FileMetadata } from '../../../../../entities/workspace/model/file-metadata.js';
import type { MarkdownWorkspaceTab, SavedMarkdownWorkspaceTab } from '../../../../../entities/workspace-tab/model/types.js';
import type { DocumentAgentState } from './state.js';

export { EMPTY_DOCUMENT_AGENT_STATE, canStopDocumentRun } from './state.js';
export type {
  DocumentAgentPhase, DocumentAgentOutcome, DocumentAgentRecovery,
  DocumentAgentRun, DocumentAgentResult, DocumentAgentState,
} from './state.js';

export interface DocumentAgentStart {
  tabId: string;
  instruction: string;
  harnessId: string;
  modelId: string;
  modelLabel?: string;
  agentLabel: string;
  effort?: string | null;
}

export interface DocumentAgentIO {
  read: (tabId: string) => MarkdownWorkspaceTab | null;
  /** Returns the persisted identity directly, without waiting for React. */
  flush: (tabId: string) => Promise<SavedMarkdownWorkspaceTab>;
  adopt: (tabId: string, content: string, metadata: FileMetadata) => void;
  /** Renames the saved file without touching its content, in the document's write order. */
  rename?: (tabId: string, title: string) => Promise<FileMetadata>;
  queueWrite: (tabId: string, write: () => Promise<FileMetadata>) => Promise<FileMetadata>;
}

export interface DocumentAgent {
  state: DocumentAgentState;
  /** Claims document ownership synchronously; false means nothing was admitted. */
  start: (input: DocumentAgentStart) => boolean;
  stop: () => void;
  respond: (requestId: string, response: Record<string, unknown>) => Promise<void>;
  /** Clears a finished result and returns its request, so the prompt can be edited and sent again. */
  reclaim: (tabId: string) => DocumentAgentStart | null;
  dismissNotice: () => void;
  settleForThreads: (threadIds: ReadonlySet<string>) => Promise<boolean>;
}
