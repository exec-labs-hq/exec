import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import { HarnessThreadView } from '../../conversations/transcript/public.js';
import { ThreadTranscriptSkeleton } from '../../../components/skeletons/index.js';
import { PersonalTaskChat } from './PersonalTaskChat.js';

export interface LiveTaskChatProps {
  purpose?: 'personal' | null;
  taskKnown?: boolean;
  conversationId: string;
  initialSnapshot?: HarnessConversationSnapshot;
  resumeState?: 'resuming' | 'failed';
  worktreePath: string | null;
  bottomInset: number;
  onViewChanges: () => void;
  onReviewChanges: () => void;
  onReconnect: () => Promise<void>;
  onStartNewChat: () => void;
  onCompose?: (prompt: string) => void;
  onStateChange: (state: string) => void;
}

/** Adapts task-owned state to the canonical live conversation transcript. */
export function LiveTaskChat({
  purpose,
  taskKnown = true,
  conversationId,
  initialSnapshot,
  resumeState,
  worktreePath,
  bottomInset,
  onViewChanges,
  onReviewChanges,
  onReconnect,
  onStartNewChat,
  onCompose,
  onStateChange,
}: LiveTaskChatProps): React.JSX.Element {
  if (!taskKnown) return <ThreadTranscriptSkeleton />;
  if (purpose === 'personal') {
    return <PersonalTaskChat {...{ conversationId, initialSnapshot, resumeState, worktreePath, bottomInset,
      onViewChanges, onReviewChanges, onReconnect, onStartNewChat, onCompose, onStateChange }} />;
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
      onStateChange={onStateChange}
    />
  );
}
