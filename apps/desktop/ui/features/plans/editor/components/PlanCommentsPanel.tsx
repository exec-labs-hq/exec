import { useCallback } from 'react';

import type { CanvasApi } from '../../../workspace/documents/canvas/public.js';
import { PlanComments } from './PlanComments.js';
import type { CommentThread } from '../comments/model/plan-comments.js';
import type { PlanComments as PlanCommentsState } from '../hooks/usePlanComments.js';

/** Connects comment actions requiring the live document to the comment rail view. */
export function PlanCommentsPanel({
  planId,
  comments,
  draft,
  editorRef,
  onRequestWriting,
  canSendToAgent,
  onSendToAgent,
}: {
  planId: string;
  comments: PlanCommentsState;
  draft: string;
  editorRef: React.RefObject<CanvasApi | null>;
  onRequestWriting: () => void;
  canSendToAgent: boolean;
  onSendToAgent: (thread: CommentThread) => void;
}): React.JSX.Element {
  const isAnchorPresent = useCallback(
    (thread: CommentThread): boolean => {
      const quoted = thread.root.anchorSelection.trim();
      return !!quoted && draft.includes(quoted);
    },
    [draft],
  );

  return (
    <PlanComments
      planId={planId}
      threads={comments.threads}
      displayNameOf={comments.displayNameOf}
      isPending={comments.pending}
      canSendToAgent={canSendToAgent}
      isAnchorPresent={isAnchorPresent}
      onJump={(thread) => {
        onRequestWriting();
        editorRef.current?.revealText(thread.root.anchorSelection);
      }}
      onToggleResolved={(thread) =>
        comments.setState(thread.root.id, thread.isResolved ? 'open' : 'resolved')}
      onReply={(thread, body) => void comments.reply(thread.root.id, body)}
      onSendToAgent={onSendToAgent}
    />
  );
}
