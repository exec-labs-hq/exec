import {
  closePlanHarnessSession,
  createPlanHarnessSession,
  sendPlanHarnessText,
} from '../../../../platform/tauri/harness/plans.js';
import type { TurnScope } from '../model/agent-turn.js';

/** A turn owned by one plan, in that plan's execution scope. */
export function planTurnScope(planId: string, repositoryId: string): TurnScope {
  return {
    create: (harnessId, modelId) => createPlanHarnessSession(planId, repositoryId, harnessId, modelId),
    send: (sessionId, text) => sendPlanHarnessText(planId, sessionId, text),
    close: (sessionId) => closePlanHarnessSession(planId, sessionId),
  };
}
