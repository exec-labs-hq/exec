import type {
  AcknowledgedResult,
  SessionReadyResult,
} from '../../../../../../../packages/core/src/harness-host/protocol.js';

/** The three session operations a turn needs, already bound to their owner. */
export interface TurnScope {
  create: (harnessId: string, modelId: string | null) => Promise<SessionReadyResult>;
  send: (sessionId: string, text: string) => Promise<AcknowledgedResult>;
  close: (sessionId: string) => Promise<AcknowledgedResult>;
}

/** How long a turn may go without an event before it is treated as lost. */
export const AGENT_TURN_IDLE_TIMEOUT_MS = 10 * 60 * 1000;

/** The maximum duration a turn may run, regardless of progress events. */
export const AGENT_TURN_CEILING_MS = 60 * 60 * 1000;

/** Shown when the session could not be closed, so the agent may still write. */
export const UNCONTROLLED_COPY = "Exec couldn't stop the agent. Try again.";

/** How a turn ended, including whether its backing session was proven closed. */
export type TurnTermination =
  | { kind: 'completed' }
  | { kind: 'stopped' }
  | { kind: 'failed'; message: string }
  | { kind: 'uncontrolled'; message: string };

/** How the turn itself ended, before the session's closure is known. */
export type TurnEnd = Exclude<TurnTermination, { kind: 'uncontrolled' }>;

/** The harness-provided activity a surface may display while a turn runs. */
export interface TurnProgress {
  label: string;
  detail?: string;
}

/** The bounded lifecycle contract for an active agent turn. */
export interface AgentTurnHandle {
  readonly settled: Promise<TurnTermination>;
  stop: () => Promise<void>;
  isClosed: () => boolean;
  outputText: () => string;
  release: () => void;
}
