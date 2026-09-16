/** Narrow, Node-safe port for feature runtimes that run bounded agent turns. */
export {
  AGENT_TURN_CEILING_MS,
  AGENT_TURN_IDLE_TIMEOUT_MS,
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
