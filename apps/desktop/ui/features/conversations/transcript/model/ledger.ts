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

/**
 * Epoch ms when the running turn began, or null when it is not known yet. The ledger writes a
 * turn and its user item in one transaction with one clock reading, so the item's `createdAt` is
 * the turn's start.
 *
 * The latest turn counts while it is open or finalizing: the binding can still read "working"
 * then, and dropping it would make the counter jump down. A turn that has settled does not. The
 * binding turns "working" before the next turn is loaded, and the old turn's start would show
 * as minutes of work that never happened.
 */
export function latestTurnStartedAt(
  turns: readonly HarnessLedgerTurn[],
  items: readonly HarnessLedgerItem[],
): number | null {
  const turn = turns.at(-1);
  if (!turn || (turn.terminalState !== null && turn.lifecycleState !== 'finalizing')) return null;
  const userItem = items.find((item) => item.id === turn.userItemId);
  return userItem ? userItem.createdAt * 1000 : null;
}

/** The latest item sequence visible in this locally retained ledger window. */
export function lastHarnessLedgerSequence(
  items: HarnessLedgerItem[],
  fallback: number,
): number {
  return items.reduce((maximum, item) => Math.max(maximum, item.sequence), fallback);
}
