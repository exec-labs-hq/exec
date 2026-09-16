import type { LoopView } from './contracts.js';
import { reasonText } from './loop-run-presentation.js';
import { runStatusMeta } from './loop-presentation.js';
import { formatMoment } from './loop-time-formatters.js';

export function latestRunLine(loop: LoopView): string {
  const run = loop.latestRun;
  return run ? formatMoment(run.startedAtMs ?? run.createdAtMs) : 'Never';
}

export function nextOrLatest(loop: LoopView): string {
  const run = loop.latestRun;
  if (run && (run.status === 'queued' || run.status === 'preparing')) {
    const reason = reasonText(run.reasonCode);
    if (run.status === 'queued' && reason) return reason;
    return runStatusMeta(run.status).label;
  }
  if (loop.state === 'paused') return 'Paused';
  if (loop.nextDueAtMs) return formatMoment(loop.nextDueAtMs);
  return run ? formatMoment(run.updatedAtMs) : 'Not scheduled';
}
