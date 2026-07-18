/** Event-order reducer for the Conductor-style execution Turn Log. */
import type { AgentToolPayload } from '../../shared/events.js';

export interface AgentEntry {
  kind: 'agent';
  id: number;
  text: string;
}
export interface ToolEntry {
  kind: 'tool';
  id: number;
  tool: AgentToolPayload;
}
export type TurnEntry = AgentEntry | ToolEntry;

export interface ExecutionTurn {
  id: number;
  user: string;
  userFinal: boolean;
  entries: TurnEntry[];
  complete: boolean;
  startedAt: number;
  endedAt?: number;
}

export interface TurnLogState {
  turns: ExecutionTurn[];
  nextId: number;
}

export const INITIAL_TURN_LOG: TurnLogState = { turns: [], nextId: 1 };

export type TurnLogAction =
  | { type: 'reset' }
  | { type: 'stt_partial'; text: string }
  | { type: 'stt_final'; text: string }
  | { type: 'token'; text: string }
  | { type: 'tool'; tool: AgentToolPayload }
  | { type: 'complete' };

const now = (): number => Date.now();

function close(turn: ExecutionTurn): ExecutionTurn {
  return turn.complete ? turn : { ...turn, complete: true, userFinal: true, endedAt: now() };
}

function withCurrent(state: TurnLogState, update: (turn: ExecutionTurn) => ExecutionTurn): TurnLogState {
  if (!state.turns.length) return state;
  const turns = state.turns.slice();
  const current = turns[turns.length - 1];
  if (current) turns[turns.length - 1] = update(current);
  return { ...state, turns };
}

function openUser(state: TurnLogState, text: string, final: boolean): TurnLogState {
  const previous = state.turns.map(close);
  return {
    turns: [
      ...previous,
      {
        id: state.nextId,
        user: text,
        userFinal: final,
        entries: [],
        complete: false,
        startedAt: now(),
      },
    ],
    nextId: state.nextId + 1,
  };
}

export function reduceTurnLog(state: TurnLogState, action: TurnLogAction): TurnLogState {
  switch (action.type) {
    case 'reset':
      return INITIAL_TURN_LOG;
    case 'stt_partial': {
      const current = state.turns.at(-1);
      if (current && !current.userFinal && !current.entries.length) {
        return withCurrent(state, (turn) => ({ ...turn, user: action.text }));
      }
      return openUser(state, action.text, false);
    }
    case 'stt_final': {
      const current = state.turns.at(-1);
      if (current && !current.userFinal && !current.entries.length) {
        return withCurrent(state, (turn) => ({ ...turn, user: action.text, userFinal: true }));
      }
      return openUser(state, action.text, true);
    }
    case 'token': {
      if (!state.turns.length) {
        return {
          turns: [{
            id: state.nextId,
            user: '',
            userFinal: true,
            entries: [{ kind: 'agent', id: state.nextId + 1, text: action.text }],
            complete: false,
            startedAt: now(),
          }],
          nextId: state.nextId + 2,
        };
      }
      return withCurrent(state, (turn) => {
        const entries = turn.entries.slice();
        const last = entries.at(-1);
        if (last?.kind === 'agent') entries[entries.length - 1] = { ...last, text: last.text + action.text };
        else entries.push({ kind: 'agent', id: state.nextId, text: action.text });
        return { ...turn, userFinal: true, entries };
      });
    }
    case 'tool': {
      let found = false;
      const turns = state.turns.map((turn) => ({
        ...turn,
        entries: turn.entries.map((entry) => {
          if (entry.kind === 'tool' && entry.tool.id === action.tool.id) {
            found = true;
            return { ...entry, tool: action.tool };
          }
          return entry;
        }),
      }));
      if (found) return { ...state, turns };
      if (!turns.length) return state;
      const current = turns[turns.length - 1];
      if (current) current.entries = [...current.entries, { kind: 'tool', id: state.nextId, tool: action.tool }];
      return { turns, nextId: state.nextId + 1 };
    }
    case 'complete':
      return withCurrent(state, close);
  }
}
