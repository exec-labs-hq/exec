import type { ReactNode } from 'react';

import type { HarnessConversationSnapshot } from '../../../../entities/harness/model/conversation.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';
import type { TranscriptOutput } from '../hooks/useTranscriptActions.js';
import type { TranscriptTask } from './task-markers.js';
import type { WorkspaceFileLinkPort } from './thread-primitives.js';

/** Public input contract for the canonical durable Harness transcript. */
export interface HarnessThreadViewProps {
  conversationId: string;
  initialSnapshot?: HarnessConversationSnapshot;
  /** Presents saved conversation history without decision or attachment actions. */
  readOnly?: boolean;
  scrollLabelledBy?: string;
  resumeState?: 'resuming' | 'failed';
  /** Worktree whose Git status accompanies this conversation's latest completed task. */
  worktreePath?: string | null;
  /** Bottom inset in px to clear the docked composer. */
  bottomInset?: number;
  onStartNewChat?: () => void;
  /** Shown when the conversation has no messages, in place of the new-chat welcome. */
  emptyContent?: ReactNode;
  onCompose?: (prompt: string) => void;
  /** Sends text as the person's next message. Interactive views use it; absent, their send buttons stay disabled. */
  onSendMessage?: (text: string) => void;
  onCloseConversation?: () => void;
  onReconnect?: () => Promise<void>;
  onStateChange?: (state: string) => void;
  /** The plan task the agent declared. Used only to mark where its work begins. */
  currentTask?: TranscriptTask | null;
  onViewChanges?: () => void;
  onReviewChanges?: () => void;
  onSnapshotLoaded?: (snapshot: HarnessConversationSnapshot) => void;
  onOpenOutput?: (input: TranscriptOutput) => void;
  workspaceFileLinks?: WorkspaceFileLinkPort;
  onForkToManaged?: (harnessId: string, displayName: string) => void;
  onForkToTerminal?: (agent: TerminalPromptAgent) => void;
}
