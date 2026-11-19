import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import { HarnessThreadView } from '../../conversations/transcript/public.js';
import { ThreadTranscriptSkeleton } from '../../../components/skeletons/index.js';
import type { PersonalOverview } from '../model/personal-overview.js';
import type { PersonalResourceOpenPort, PersonalResult } from '../model/personal-types.js';
import { PersonalTaskChat } from './PersonalTaskChat.js';
import type { PersonalIdentity } from '../../../entities/harness/model/personal-appearance.js';

/** What a fork hands the host: the agent to continue on and the earlier conversation as text. */
export interface TaskForkRequest { harnessId: string; displayName: string; text: string }

export interface LiveTaskChatProps {
  purpose?: 'personal' | null;
  personalIdentity?: PersonalIdentity | undefined;
  taskKnown?: boolean;
  conversationId: string;
  initialSnapshot?: HarnessConversationSnapshot;
  resumeState?: 'resuming' | 'failed';
  worktreePath: string | null;
  bottomInset: number;
  /** Width of a panel floating over the chat's right edge, so the scrollbar can stay at the far edge. */
  rightInset?: number;
  onViewChanges: () => void;
  onReviewChanges: () => void;
  onReconnect: () => Promise<void>;
  onStartNewChat: () => void;
  /** Continues this task as a new one on another coding agent. Absent hides the fork button. */
  onFork?: (request: TaskForkRequest) => void;
  onCompose?: (prompt: string) => void;
  /** Sends text as the person's next message, for the interactive views an agent writes into the chat. */
  onSendMessage?: (text: string) => void;
  /** Typed host port for opening a result. Absent until the host wires the resource viewer. */
  onOpenResource?: PersonalResourceOpenPort;
  /** Quiet notice of every result in the projection, so open resource tabs can refresh metadata. */
  onResultsObserved?: (results: readonly PersonalResult[]) => void;
  /** The task's live work as the sidebar lists it, re-announced whenever it changes. */
  onOverviewObserved?: (overview: PersonalOverview) => void;
  /** A worker row the sidebar asked the chat to bring into view. Cleared through `onWorkerFocused`. */
  focusWorkerId?: string | null;
  onWorkerFocused?: () => void;
  onStateChange: (state: string) => void;
}

/** Adapts task-owned state to the canonical live conversation transcript. */
export function LiveTaskChat({
  purpose,
  personalIdentity,
  taskKnown = true,
  conversationId,
  initialSnapshot,
  resumeState,
  worktreePath,
  bottomInset,
  rightInset,
  onViewChanges,
  onReviewChanges,
  onReconnect,
  onStartNewChat,
  onFork,
  onCompose,
  onSendMessage,
  onOpenResource,
  onResultsObserved,
  onOverviewObserved,
  focusWorkerId,
  onWorkerFocused,
  onStateChange,
}: LiveTaskChatProps): React.JSX.Element {
  if (!taskKnown) return <ThreadTranscriptSkeleton />;
  if (purpose === 'personal') {
    return <PersonalTaskChat {...{ personalIdentity, conversationId, initialSnapshot, resumeState, worktreePath, bottomInset, rightInset,
      onViewChanges, onReviewChanges, onReconnect, onStartNewChat, onFork, onCompose, onSendMessage, onOpenResource, onResultsObserved,
      onOverviewObserved, focusWorkerId, onWorkerFocused, onStateChange }} />;
  }
  return (
    <HarnessThreadView
      key={conversationId}
      conversationId={conversationId}
      initialSnapshot={initialSnapshot}
      resumeState={resumeState}
      worktreePath={worktreePath}
      bottomInset={bottomInset}
      onViewChanges={onViewChanges}
      onReviewChanges={onReviewChanges}
      onReconnect={onReconnect}
      onStartNewChat={onStartNewChat}
      onCompose={onCompose}
      onSendMessage={onSendMessage}
      onStateChange={onStateChange}
    />
  );
}
