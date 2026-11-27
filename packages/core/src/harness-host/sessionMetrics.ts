import { METRIC_DEFINITIONS, type MetricLabels } from '../metrics/catalog.generated.js';
import { metrics } from '../metrics/index.js';
import type { HarnessEvent } from './protocol.js';
import type { ActiveTurnState } from './turnSettlement.js';

type SessionOperation = MetricLabels['exec_agent_session_operations_total'];
type HarnessLabel = SessionOperation['harness'];

/** The harnesses the catalog names. Read from it, so adding one is a catalog edit only. */
const KNOWN_HARNESSES: ReadonlySet<string> = new Set(
  METRIC_DEFINITIONS.find((d) => d.name === 'exec_agent_unknown_vendor_events_total')?.labels[0]?.values ?? [],
);

/** Harness ids are open strings; the metric label is a closed set, so anything else is `other`. */
export function harnessLabel(harnessId: string): HarnessLabel {
  return (KNOWN_HARNESSES.has(harnessId) ? harnessId : 'other') as HarnessLabel;
}

/**
 * Counts one create or resume request and how long it took to bind. The outcome
 * type is the catalog's own union, so a code added to the host without a catalog
 * entry fails to compile instead of being refused at run time.
 */
export function recordSessionOperationMetrics(
  harnessId: string,
  operation: 'session.create' | 'session.resume',
  outcome: SessionOperation['outcome'],
  durationMs: number,
): void {
  const harness = harnessLabel(harnessId);
  metrics.inc('exec_agent_session_operations_total', {
    harness,
    operation: operation === 'session.create' ? 'create' : 'resume',
    outcome,
  });
  metrics.observe('exec_agent_session_operation_duration_seconds', durationMs / 1000, { harness });
}

type TurnOutcome = MetricLabels['exec_agent_turns_total']['outcome'];

/**
 * Counts one settled turn and returns it, so the host's claim of the turn reads as before.
 * The host's single-writer latch settles a turn once, so this records once.
 */
export function recordTurnSettled(harnessId: string, turn: ActiveTurnState, status: string, now: number): ActiveTurnState {
  const harness = harnessLabel(harnessId);
  const outcome: TurnOutcome = status === 'completed' || status === 'failed' ? status : 'interrupted';
  metrics.inc('exec_agent_turns_total', { harness, outcome });
  metrics.observe('exec_agent_turn_duration_seconds', Math.max(0, now - turn.startedAt) / 1000, { harness });
  // Returning `turn` keeps the single-expression latch assignment in `host.ts` net-zero lines.
  return turn;
}

/** The same, for a terminal event the adapter itself reported. */
export function recordAdapterTurnSettled(harnessId: string, turn: ActiveTurnState, event: HarnessEvent, now: number): ActiveTurnState {
  return recordTurnSettled(harnessId, turn, event.kind === 'turn' ? event.status : 'interrupted', now);
}
