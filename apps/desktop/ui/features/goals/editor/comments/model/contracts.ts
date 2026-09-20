import type { PlanComment } from '../../../model/contracts.js';

/** One root comment and its one permitted flat reply level, ready to render. */
export interface PlanCommentThread {
  root: PlanComment;
  replies: PlanComment[];
  isResolved: boolean;
}

/** Pure presentation inputs for one Plan comment thread card. */
export interface PlanCommentCardProps {
  thread: PlanCommentThread;
  displayNameOf: (userId: string | undefined) => string;
  isPending: boolean;
  canJump: boolean;
  canSendToAgent: boolean;
  onJump: () => void;
  onToggleResolved: () => void;
  onReply: (body: string) => void;
  onSendToAgent: () => void;
}
