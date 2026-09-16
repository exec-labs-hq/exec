import { useEffect, useState } from 'react';

import { listHarnessConversationPage } from '../../../../platform/tauri/harness/conversations.js';

/** Two rows answer "more than one". Nothing here ever reads a transcript. */
export const CONVERSATION_TARGET_PROBE_LIMIT = 2;

/** Reports whether durable and unsent chat targets create a meaningful choice. */
export function useMultipleConversationTargets({
  threadId,
  refreshToken,
  openChatTabs,
  hasUnsentDraft,
}: {
  threadId: string | null;
  refreshToken: number;
  openChatTabs: number;
  hasUnsentDraft: boolean;
}): boolean {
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
      // A failed query leaves the last durable answer visible rather than
      // making a transient failure look like no destination exists.
      .catch(() => undefined);
    return () => { active = false; };
  }, [threadId, refreshToken]);

  const savedTargets = saved.threadId === threadId ? saved.count : 0;
  return openChatTabs > 1 || savedTargets + (hasUnsentDraft ? 1 : 0) > 1;
}
