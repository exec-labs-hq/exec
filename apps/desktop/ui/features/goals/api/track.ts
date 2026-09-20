import { invokeFinite } from '../../../platform/tauri/client.js';
import { isBrowserPreview } from '../../../platform/tauri/runtime.js';
import { decodeGoalTabGoal, type GoalTabDetail } from '../model/goal-tab.js';

export interface TrackedConversationGoal {
  goal: GoalTabDetail['goal'];
  created: boolean;
}

/** Promote one existing conversation without starting a Goal Run. */
export async function trackConversationGoal(conversationId: string): Promise<TrackedConversationGoal> {
  if (isBrowserPreview) throw new Error('Goal tracking is unavailable in the browser preview.');
  const value = await invokeFinite<unknown>('goal_track_conversation', {
    conversation_id: conversationId,
  });
  if (!value || typeof value !== 'object' || !('goal' in value) || !('created' in value)) {
    throw new Error('Goal tracking returned an invalid response.');
  }
  const result = value as { goal: unknown; created: unknown };
  if (typeof result.created !== 'boolean') {
    throw new Error('Goal tracking returned an invalid response.');
  }
  return { goal: decodeGoalTabGoal(result.goal), created: result.created };
}
