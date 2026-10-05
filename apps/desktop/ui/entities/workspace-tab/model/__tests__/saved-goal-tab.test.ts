import { expect, test } from 'vitest';
import { deserializeWorkspaceTabs } from '../deserialization-v1.js';

test('deserializeWorkspaceTabs drops a saved goal tab and activates the remaining chat', () => {
  const restored = deserializeWorkspaceTabs(JSON.stringify({
    version: 1,
    activeId: 'retired-tab',
    tabs: [
      { id: 'retired-tab', kind: 'goal', title: 'Old goal', goalId: 'old-goal', planId: null, view: 'runs' },
      { id: 'chat-tab', kind: 'chat', title: 'Chat', sessionId: 'conversation-1', threadId: 'thread-1' },
    ],
  }));

  expect(restored?.tabs).toHaveLength(1);
  expect(restored?.tabs[0]?.id).toBe('chat-tab');
  expect(restored?.activeId).toBe('chat-tab');
});

test('a saved workspace containing only the retired tab restores empty at version 1', () => {
  const restored = deserializeWorkspaceTabs(JSON.stringify({
    version: 1, activeId: 'retired-tab',
    tabs: [{ id: 'retired-tab', kind: 'goal', title: 'Old goal', goalId: 'old-goal', planId: null, view: 'changes' }],
  }));
  expect(restored).toEqual({ tabs: [], activeId: '' });
});
