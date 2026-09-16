import { useEffect, useState } from 'react';

/** Local disclosure and reply state for one thread. Durable thread state remains in the caller. */
export function usePlanCommentCardController({
  isResolved,
  onReply,
}: {
  isResolved: boolean;
  onReply: (body: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [replying, setReplying] = useState(false);

  useEffect(() => {
    if (isResolved) setExpanded(false);
  }, [isResolved]);

  return {
    expanded,
    replying,
    collapseReply: () => setReplying(false),
    expand: () => setExpanded(true),
    submitReply: (body: string) => {
      setReplying(false);
      onReply(body);
    },
    toggleExpanded: () => setExpanded((current) => !current),
    startReply: () => setReplying(true),
  };
}
