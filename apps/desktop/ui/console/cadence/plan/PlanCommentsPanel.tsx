/**
 * The comment column bound to one plan's document.
 *
 * Two of the four thread actions need the live document - jumping to the quoted
 * text, and knowing whether that text still exists - so the binding lives here
 * rather than in the composition root. What is left for the page is the one
 * action that belongs to the composer: handing a thread to an agent.
 */
import { useCallback } from "react";
import type { CanvasApi } from "../../editor/canvas/index.js";
import { PlanComments } from "./PlanComments.js";
import type { CommentThread } from "./plan-comments.js";
import type { PlanComments as PlanCommentsState } from "./usePlanComments.js";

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
  /** The document as it stands, which is what an anchor must be found in. */
  draft: string;
  editorRef: React.RefObject<CanvasApi | null>;
  /** Bring the writing view forward. Jumping to quoted text needs to show it. */
  onRequestWriting: () => void;
  canSendToAgent: boolean;
  onSendToAgent: (thread: CommentThread) => void;
}): React.JSX.Element {
  // A thread points at text a person quoted. The plan is editable, so that text
  // may be gone; the card says so rather than offering a jump to nowhere.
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
        // The anchor is a range in the editor, so the editor is what can show
        // it. Asking for the writing view first is the whole of the handling
        // this needs, because the editor is mounted in both modes.
        onRequestWriting();
        editorRef.current?.revealText(thread.root.anchorSelection);
      }}
      onToggleResolved={(thread) =>
        comments.setState(thread.root.id, thread.isResolved ? "open" : "resolved")}
      onReply={(thread, body) => void comments.reply(thread.root.id, body)}
      onSendToAgent={onSendToAgent}
    />
  );
}
