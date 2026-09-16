import { listCurrentHarnessConversations } from '../../../../platform/tauri/harness/conversations.js';
import type { PlanConversation } from '../model/plan-work-context.js';

/** Reads only current-process sessions, never durable historical chat metadata. */
export async function readPlanConversations(threadId: string): Promise<PlanConversation[]> {
  const current = await listCurrentHarnessConversations(threadId);
  return current.map((item) => ({
    isLive: true,
    activity: item.activity,
    agentDisplayName: item.agentDisplayName,
    updatedAt: item.updatedAt,
  }));
}
