import type { HarnessLedgerTurn } from '../../../../../entities/harness/model/ledger.js';
import type { FormattedTurnOutcome, HarnessTurnStatus } from './contracts.js';

export function turnOutcome(status: HarnessTurnStatus, incomplete: boolean): string {
  if (incomplete && status === 'completed') return 'Some conversation output is not saved.';
  switch (status) {
    case 'completed': return 'Task completed';
    case 'interrupted': return 'Task stopped';
    case 'failed': return 'Task could not finish';
    case 'cancelled': return 'Task cancelled';
    case 'working': return 'Working';
  }
}

/** The only formatter allowed to compose execution outcome with saved-output truth. */
export function formatTurnOutcome(
  terminalState: HarnessLedgerTurn['terminalState'],
  outputDisposition: HarnessLedgerTurn['outputDisposition'],
): FormattedTurnOutcome | null {
  if (!terminalState) return null;
  if (terminalState === 'completed') {
    switch (outputDisposition) {
      case 'partial':
        return { primary: 'Task finished, but some saved output is incomplete.', tone: 'muted' };
      case 'missing':
        return { primary: 'Task finished, but some conversation output is missing.', tone: 'muted' };
      case 'unverified_empty':
        return { primary: 'Task finished without a saved written response.', tone: 'muted' };
      case 'present':
      case 'recovered':
      case 'intentionally_empty':
      case null:
        return { primary: 'Task completed', tone: 'muted' };
    }
  }
  const primary = terminalState === 'failed'
    ? 'Task could not finish'
    : terminalState === 'interrupted'
      ? 'Task stopped'
      : 'Task cancelled';
  const secondary = outputDisposition === 'partial'
    ? 'Some saved output is incomplete.'
    : outputDisposition === 'missing'
      ? 'Some conversation output is missing.'
      : outputDisposition === 'unverified_empty'
        ? 'No saved written response was observed.'
        : undefined;
  return { primary, ...(secondary ? { secondary } : {}), tone: 'danger' };
}
