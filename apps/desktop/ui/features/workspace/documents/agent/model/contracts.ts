import type { FileMetadata } from '../../../../../entities/workspace/model/file-metadata.js';
import type { MarkdownWorkspaceTab } from '../../../../../entities/workspace-tab/model/types.js';

/**
 * `running` is the agent's turn, `settling` is putting the document back or
 * taking what it wrote, and `blocked` is where we stay when one of those could
 * not be completed. The document is locked in all three: only the absence of a
 * run means what is on screen and what is on disk are the same thing.
 */
export type DocumentAgentPhase = 'running' | 'settling' | 'blocked';

/** What went wrong, and therefore what the person can do about it. */
export interface DocumentAgentRecovery {
  kind: 'stop-failed' | 'restore-failed';
  message: string;
  retryLabel: string;
  onRetry: () => void;
  /**
   * Abandon the person's bytes and take what is on disk instead. Offered only
   * when the agent is known to be stopped: adopting a file another process may
   * still be writing would move the disagreement somewhere newer.
   */
  onKeepAgentText: (() => void) | null;
}

export interface DocumentAgentRun {
  tabId: string;
  /** The worktree the turn runs in, so a workspace being removed can find it. */
  threadId: string;
  phase: DocumentAgentPhase;
  /** The agent's own display name, for copy that names who is working. */
  agentLabel: string;
  /** When the turn began, so a surface can show how long it has been working. */
  startedAt: number;
  /**
   * The agent's latest step, in its own words, or null before it reports one.
   *
   * A document turn can spend minutes reading, searching, and running commands
   * before it writes anything. Without this the surface can only say that
   * something is happening, which is indistinguishable from nothing happening.
   */
  activity: string | null;
  recovery: DocumentAgentRecovery | null;
}

export interface DocumentAgentState {
  /** The live turn, or the one held in recovery. Null when nothing is running. */
  run: DocumentAgentRun | null;
  /** How the last turn ended, for the document it ended in. */
  notice: { tabId: string; message: string } | null;
  /**
   * The bytes one document had before its last completed turn, so the person
   * can put it back in one action. Superseded by the next turn, and meaningless
   * once they edit the document themselves - the surface decides that by
   * comparing, rather than this hook tracking every keystroke.
   */
  undo: { tabId: string; path: string; content: string; agentLabel: string } | null;
}

export interface DocumentAgentStart {
  tabId: string;
  instruction: string;
  harnessId: string;
  modelId: string;
  agentLabel: string;
}

export interface DocumentAgentIO {
  /** The document as it currently stands, or null once its tab is gone. */
  read: (tabId: string) => MarkdownWorkspaceTab | null;
  /** Make disk match the editor for this document. Rejects if it cannot. */
  flush: (tabId: string) => Promise<void>;
  /** Take these bytes as the document's saved, on-disk state. */
  adopt: (tabId: string, content: string, metadata: FileMetadata) => void;
  /**
   * Run one write behind every other write already admitted for this document.
   *
   * A turn is not the only writer a document has - a save the person asked for
   * a moment earlier may still be in flight - so the agent's writes take their
   * place in the same queue rather than racing it.
   */
  queueWrite: (tabId: string, write: () => Promise<FileMetadata>) => Promise<FileMetadata>;
}

export interface DocumentAgent {
  state: DocumentAgentState;
  start: (input: DocumentAgentStart) => void;
  stop: () => void;
  /** Put a document back to the bytes it had before its last turn. */
  revert: (tabId: string) => void;
  dismissNotice: () => void;
  /**
   * End any turn running in one of these worktrees and put its document back.
   *
   * Answers false when that could not be achieved, which is the only honest
   * answer a caller about to delete the folder can act on.
   */
  settleForThreads: (threadIds: ReadonlySet<string>) => Promise<boolean>;
}

/** The idle state is shared so every first render starts with the same shape. */
export const EMPTY_DOCUMENT_AGENT_STATE: DocumentAgentState = { run: null, notice: null, undo: null };
