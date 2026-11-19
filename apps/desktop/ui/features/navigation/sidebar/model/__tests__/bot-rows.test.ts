import { expect, test } from 'vitest';
import { botLabel, splitBots } from '../bot-rows.js';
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
  expect(botLabel({ title: 'R', state: 'preparing' })).toBe('R, Working');
  expect(botLabel({ title: 'R', state: 'needs_attention' })).toBe('R, Needs you');
  expect(botLabel({ title: 'R', state: 'idle' })).toBe('R, Ready');
});
