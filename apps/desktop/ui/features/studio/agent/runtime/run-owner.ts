import type { AgentTurnHandle } from '../../../conversations/transcript/agent-turn/public.js';
import type { CanvasAgentStart } from '../model/contracts.js';
import type { RunOutcome } from '../model/run-summary.js';
import type { CanvasRunSignals } from '../model/run-signals.js';
import type { RunListeners } from './canvas-run-listeners.js';
import type { ScopeOwner } from './canvas-turn-scope.js';

/** The one mutable owner of a claimed run, compared by identity after every await. */
export interface RunOwner {
  readonly account: string;
  readonly epoch: number;
  /** Deeply frozen at claim; the prompt is built once from it. */
  readonly request: CanvasAgentStart;
  readonly title: string;
  cancelled: boolean;
  /** Progress and decisions no longer repaint once settlement begins. */
  settleStarted: boolean;
  released: boolean;
  listeners: RunListeners | null;
  signals: CanvasRunSignals | null;
  scope: ScopeOwner | null;
  closeNow: (() => Promise<void>) | null;
  handle: AgentTurnHandle | null;
  settling: Promise<void> | null;
  closing: Promise<void> | null;
  promptText: string | null;
  outcome: RunOutcome | null;
  failure: string | null;
}

export function createRunOwner(request: CanvasAgentStart, title: string, account: string, epoch: number): RunOwner {
  return {
    account, epoch, request, title, cancelled: false, settleStarted: false, released: false,
    listeners: null, signals: null, scope: null, closeNow: null, handle: null,
    settling: null, closing: null, promptText: null, outcome: null, failure: null,
  };
}
