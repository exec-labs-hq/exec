/** Narrow contract for features that follow one turn of an agent without owning the conversation. */
export { listenForAgentTurn } from './transcript/runtime/agent-turn-stream.js';
export type { AgentTurnStream, ListenForAgentTurnOptions } from './transcript/runtime/agent-turn-stream.js';
export type { TurnDecision, TurnEnd, TurnProgress } from './transcript/model/agent-turn.js';
