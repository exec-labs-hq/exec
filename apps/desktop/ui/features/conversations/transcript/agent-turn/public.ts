/** Narrow, Node-safe port for feature runtimes that run bounded agent turns. */
export {
  UNCONTROLLED_COPY,
} from '../model/agent-turn.js';
export type {
  AgentTurnHandle,
  TurnProgress,
  TurnScope,
  TurnTermination,
} from '../model/agent-turn.js';
export { startAgentTurn, runAgentTurn } from '../runtime/agent-turn.js';
export { planTurnScope } from '../runtime/plan-turn-scope.js';
