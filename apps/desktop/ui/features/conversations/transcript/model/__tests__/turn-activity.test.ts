import { expect, test } from 'vitest';
import { EMPTY_TURN_ACTIVITY, appendTurnActivity, settleTurnActivity } from '../turn-activity.js';
import { progressOf } from '../turn-progress.js';

test('legacy activity updates the same row while structured private messages never enter the log', () => {
  let log = EMPTY_TURN_ACTIVITY;
  for (const status of ['started', 'succeeded'] as const) {
    const progress = progressOf({ kind: 'activity', itemId: 'read', label: 'Read essay.md', detail: '1 file', status })!;
    log = appendTurnActivity(log, progress);
  }
  expect(log.items).toMatchObject([{ id: 'read', label: 'Read essay.md', status: 'succeeded', detail: '1 file' }]);
  for (const semanticType of ['assistant.message', 'assistant.reasoning', 'user.message', 'codex.reasoning']) {
    expect(progressOf({ kind: 'item_upsert', canonicalKey: 'private', revision: 1, semanticType,
      title: 'Private text', normalizedStatus: 'working', blocks: [] })).toBeNull();
  }
  for (const semanticType of ['file.change', 'tool.mcp', 'web.search', 'plan.update', 'codex.unknownTool']) {
    expect(progressOf({ kind: 'item_upsert', canonicalKey: 'visible', revision: 1, semanticType,
      title: 'A real tool call', normalizedStatus: 'succeeded', blocks: [] })).toMatchObject({ itemId: 'visible', status: 'succeeded' });
  }
});

const run = (log = EMPTY_TURN_ACTIVITY, from: number, to: number, status: 'working' | 'succeeded' = 'working') => {
  for (let i = from; i < to; i++) log = appendTurnActivity(log, { itemId: `${i}`, label: `Call ${i}`, status });
  return log;
};

test('settling never invents successful tool outcomes', () => {
  let log = run(EMPTY_TURN_ACTIVITY, 0, 3);
  expect(settleTurnActivity(log, false).items.every((item) => item.status === 'unknown')).toBe(true);
  expect(settleTurnActivity(log, true).items.every((item) => item.status === 'cancelled')).toBe(true);
  log = appendTurnActivity(log, { itemId: '2', label: 'Saved', status: 'succeeded', revision: 1 });
  expect(appendTurnActivity(log, { itemId: '2', label: 'Stale', status: 'working', revision: 0 })).toBe(log);
  expect(settleTurnActivity(log, false).items.at(-1)?.status).toBe('succeeded');
});

test('a full history drops the oldest finished step so the current tool stays visible', () => {
  let log = run(EMPTY_TURN_ACTIVITY, 0, 128, 'succeeded');
  log = appendTurnActivity(log, { itemId: 'current', label: 'Running now', status: 'working' });
  expect(log.items).toHaveLength(128);
  expect(log.omitted).toBe(1);
  expect(log.items[0]?.id).toBe('1');
  expect(log.items.at(-1)).toMatchObject({ id: 'current', status: 'working' });
  log = appendTurnActivity(log, { itemId: 'current', label: 'Running now', status: 'succeeded' });
  expect(log.items.at(-1)?.status).toBe('succeeded');
});

test('unfinished steps are kept ahead of finished ones when the history is full', () => {
  let log = run(EMPTY_TURN_ACTIVITY, 0, 128);
  log = appendTurnActivity(log, { itemId: '5', label: 'Call 5', status: 'succeeded' });
  log = appendTurnActivity(log, { itemId: 'next', label: 'Next', status: 'working' });
  expect(log.items.some((item) => item.id === '5')).toBe(false);
  expect(log.items[0]?.id).toBe('0');
});

test('a late event for a dropped step cannot return as a new step', () => {
  let log = run(EMPTY_TURN_ACTIVITY, 0, 130, 'succeeded');
  const before = log;
  log = appendTurnActivity(log, { itemId: '0', label: 'Call 0', status: 'succeeded', revision: 2 });
  log = appendTurnActivity(log, { itemId: '1', label: 'Call 1', status: 'working' });
  expect(log).toBe(before);
  expect(log.omitted).toBe(2);
  expect(log.items).toHaveLength(128);
});

test('the dropped-step memory is bounded', () => {
  const log = run(EMPTY_TURN_ACTIVITY, 0, 128 + 1_100, 'succeeded');
  expect(log.evicted).toHaveLength(1_024);
  expect(log.omitted).toBe(1_100);
});
