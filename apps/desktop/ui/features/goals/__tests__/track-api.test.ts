import { expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('../../../platform/tauri/runtime.js', () => ({ isBrowserPreview: false }));

import { trackConversationGoal } from '../api/track.js';

const goal = {
  id: 'goal_1', userId: 'user_1', organizationId: '', repositoryId: 'repo_1', slug: 'auth-callers', key: 'EXE-1',
  title: 'Find auth callers', objective: 'Find every auth caller.', origin: 'chat', planId: null, priority: 'none', version: 1,
  createdAtMs: 1, updatedAtMs: 1, archivedAtMs: null,
};

test('tracks an existing conversation with only its durable identity', async () => {
  mocks.invokeFinite.mockResolvedValueOnce({ goal, created: true });

  await expect(trackConversationGoal('conversation_1')).resolves.toMatchObject({
    created: true,
    goal: { id: 'goal_1', key: 'EXE-1' },
  });
  expect(mocks.invokeFinite).toHaveBeenCalledWith('goal_track_conversation', {
    conversation_id: 'conversation_1',
  });
});
