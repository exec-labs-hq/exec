/** Narrow, Node-safe port for feature runtimes that run bounded agent turns. */
export {
  UNCONTROLLED_COPY,
} from '../model/agent-turn.js';
export type {
  AgentTurnHandle,
  TurnProgress,
  TurnDecision,
  TurnScope,
  TurnTermination,
} from '../model/agent-turn.js';
export { startAgentTurn, runAgentTurn } from '../runtime/agent-turn.js';
export { EMPTY_TURN_ACTIVITY, appendTurnActivity, settleTurnActivity } from '../model/turn-activity.js';
export type { TurnActivity, TurnActivityLog } from '../model/turn-activity.js';
