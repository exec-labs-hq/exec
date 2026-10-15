import { expect, test } from 'vitest';

import type { HarnessLedgerItem, HarnessLedgerTurn } from '../../../../../entities/harness/model/ledger.js';
import { latestTurnStartedAt } from '../ledger.js';

const turn = (
  id: string,
  ordinal: number,
  terminalState: HarnessLedgerTurn['terminalState'] = null,
  lifecycleState: string | null = null,
) => ({ id, userItemId: `${id}-user`, ordinal, terminalState, lifecycleState }) as HarnessLedgerTurn;
const userItem = (turnId: string, createdAt: number) =>
  ({ id: `${turnId}-user`, source: 'user', turnId, createdAt }) as HarnessLedgerItem;

test('is the latest turn start, from its user item, in epoch ms', () => {
  const items = [userItem('t1', 100), userItem('t2', 200)];
  expect(latestTurnStartedAt([turn('t1', 1, 'completed', 'settled'), turn('t2', 2)], items)).toBe(200_000);
});

test('keeps the start while the latest turn finalizes, so the counter never drops', () => {
  expect(latestTurnStartedAt([turn('t1', 1, 'completed', 'finalizing')], [userItem('t1', 100)])).toBe(100_000);
});

test('ignores a settled turn, so a new working state never shows the old turn as minutes of work', () => {
  expect(latestTurnStartedAt([turn('t1', 1, 'completed', 'settled')], [userItem('t1', 100)])).toBeNull();
  expect(latestTurnStartedAt([turn('t1', 1, 'failed')], [userItem('t1', 100)])).toBeNull();
});

test('is unknown without a turn or without its user item', () => {
  expect(latestTurnStartedAt([], [userItem('t1', 100)])).toBeNull();
  expect(latestTurnStartedAt([turn('t2', 2)], [userItem('t1', 100)])).toBeNull();
});
