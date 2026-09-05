/**
 * Whether the docked composer has a destination worth choosing.
 *
 * "Send to" used to be gated on how many chat tabs happened to be open, which
 * is why it came and went: closing a tab, or a restart that restores one, hid a
 * picker whose destinations were all still there. Open tabs are a view of the
 * work; conversations are the work. So this asks the store.
 *
 * A destination is a saved conversation in this worktree, plus the current
 * chat while it is still an unsent draft - a draft is somewhere a message can
 * land, and it is not saved yet. Open tabs still count, because two drafts in
 * two tabs are two destinations that no store row describes yet.
 *
 * The query is bounded to two rows: "more than one" is the whole question, and
 * a composer must never pull a history to answer it.
 */
import { useEffect, useState } from 'react';
import { listHarnessConversationPage } from '../shared/ipc.js';

/** Two rows answer "more than one". Nothing here ever reads a transcript. */
export const CONVERSATION_TARGET_PROBE_LIMIT = 2;

export function useMultipleConversationTargets({
  threadId,
  refreshToken,
  openChatTabs,
  hasUnsentDraft,
}: {
  threadId: string | null;
  /** Bumped when durable conversation metadata may have changed. */
  refreshToken: number;
  /** Chat tabs open for this worktree, drafts included. */
  openChatTabs: number;
  /** The active chat has no saved conversation behind it yet. */
  hasUnsentDraft: boolean;
}): boolean {
  // The answer is stored with the worktree it describes, so a thread switch
  // cannot show the previous worktree's answer and a refresh cannot blank the
  // picker while the next page is in flight.
  const [saved, setSaved] = useState<{ threadId: string | null; count: number }>({
    threadId: null,
    count: 0,
  });

  useEffect(() => {
    if (!threadId) return;
    let active = true;
    void listHarnessConversationPage(threadId, null, CONVERSATION_TARGET_PROBE_LIMIT)
      .then((page) => {
        if (active) setSaved({ threadId, count: page.items.length });
      })
      // A failed query means the count is unknown, not zero. Keeping the last
      // answer is what stops a transient failure from making the picker blink.
      .catch(() => undefined);
    return () => { active = false; };
  }, [threadId, refreshToken]);

  const savedTargets = saved.threadId === threadId ? saved.count : 0;
  return openChatTabs > 1 || savedTargets + (hasUnsentDraft ? 1 : 0) > 1;
}
