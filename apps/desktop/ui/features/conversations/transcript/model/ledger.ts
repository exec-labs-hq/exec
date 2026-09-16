import type { HarnessLedgerItem, HarnessLedgerTurn } from '../../../../entities/harness/model/ledger.js';

/** Merge canonical item updates without disturbing durable sequence order. */
export function mergeHarnessLedgerItems(
  current: HarnessLedgerItem[],
  next: HarnessLedgerItem[],
): HarnessLedgerItem[] {
  if (next.length === 0) return current;
  const merged = new Map(current.map((item) => [item.id, item]));
  for (const item of next) merged.set(item.id, item);
  return [...merged.values()].sort((left, right) => left.sequence - right.sequence);
}

/** Merge canonical turn updates without changing their durable ordinal order. */
export function mergeHarnessLedgerTurns(
  current: HarnessLedgerTurn[],
  next: HarnessLedgerTurn[],
): HarnessLedgerTurn[] {
  const merged = new Map(current.map((turn) => [turn.id, turn]));
  for (const turn of next) merged.set(turn.id, turn);
  return [...merged.values()].sort((left, right) => left.ordinal - right.ordinal);
}

/** The latest item sequence visible in this locally retained ledger window. */
export function lastHarnessLedgerSequence(
  items: HarnessLedgerItem[],
  fallback: number,
): number {
  return items.reduce((maximum, item) => Math.max(maximum, item.sequence), fallback);
}
