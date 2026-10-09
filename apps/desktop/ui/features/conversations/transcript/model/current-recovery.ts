import type { HarnessLedgerTurn } from '../../../../entities/harness/model/ledger.js';

export interface PersistenceFault {
  scope: 'turn' | 'session' | 'global';
  turnId: string | null;
}

export function retainPersistenceFault(
  current: PersistenceFault | null,
  next: PersistenceFault,
): PersistenceFault {
  // A later turn event cannot resolve an outstanding session or global fault.
  if (current?.scope === 'global' || (current?.scope === 'session' && next.scope !== 'global')) return current;
  return next;
}

export function hasCurrentPersistenceFault(
  fault: PersistenceFault | null,
  turns: readonly HarnessLedgerTurn[],
  incompleteTurns: ReadonlySet<string>,
): boolean {
  if (!fault) return false;
  if (fault.scope !== 'turn' || !fault.turnId) return true;
  // Keep recovery visible until the ledger can attribute this event to a turn.
  if (!turns.some(turn => turn.id === fault.turnId)) return true;
  const latest = turns.reduce<HarnessLedgerTurn | null>(
    (current, turn) => !current || turn.ordinal > current.ordinal ? turn : current, null,
  );
  return latest !== null && incompleteTurns.has(latest.id);
}
