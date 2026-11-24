import { expect, test } from 'vitest';
import { botStateLabel, splitBots } from '../bot-rows.js';
import type { TaskSummary } from '../../../../../entities/harness/model/tasks.js';

const row = (id: string, purpose?: 'personal' | null): TaskSummary => ({
  conversationId: id, scopeId: 's', title: id, purpose, harnessDisplayName: null, modelDisplayName: null, state: 'idle', updatedAt: 1,
});

test('personal rows are bots and everything else stays an earlier task, in order', () => {
  const { bots, earlier } = splitBots([row('a', 'personal'), row('x'), row('b', 'personal'), row('y', null)]);
  expect(bots.map((r) => r.conversationId)).toEqual(['a', 'b']);
  expect(earlier.map((r) => r.conversationId)).toEqual(['x', 'y']);
});

test('state words come from activity only', () => {
  expect(botStateLabel('preparing')).toBe('Working');
  expect(botStateLabel('working')).toBe('Working');
  expect(botStateLabel('needs_attention')).toBe('Needs you');
  expect(botStateLabel('idle')).toBe('Ready');
});
