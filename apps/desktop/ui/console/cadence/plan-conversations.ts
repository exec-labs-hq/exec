import {
  listCurrentHarnessConversations,
  type ConversationListItem,
} from "../../shared/ipc.js";
import type { PlanConversation } from "./plan-work-context.js";

/**
 * Conversations backed by this exact Harness Host process epoch.
 *
 * Conversation history and the thread restore pointer cannot prove liveness:
 * both survive the process that owned a session. Native code starts from the
 * bridge's current binding generations and intersects those identities with the
 * requested owned thread, so this read is exact without scanning closed history.
 */
export async function readPlanConversations(threadId: string): Promise<PlanConversation[]> {
  const current = await listCurrentHarnessConversations(threadId);
  return current.map(asPlanConversation);
}

/** The durable index already models activity and liveness; keep its vocabulary. */
function asPlanConversation(item: ConversationListItem): PlanConversation {
  return {
    // The native command returns only current-epoch sessions. Do not reuse the
    // list item's `isActive`: that field means selected for thread restore.
    isLive: true,
    activity: item.activity,
    agentDisplayName: item.agentDisplayName,
    updatedAt: item.updatedAt,
  };
}
