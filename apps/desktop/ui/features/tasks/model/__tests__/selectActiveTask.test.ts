import assert from 'node:assert/strict';
import { test } from 'vitest';

import { selectActiveTask } from '../selectActiveTask.js';
import type { HarnessConversationSnapshot } from '../../../../entities/harness/model/conversation.js';
import type { TaskSummary } from '../../../../entities/harness/model/tasks.js';

function task(conversationId: string): TaskSummary {
  return {
    conversationId,
    scopeId: 'thread_1',
    title: `Task ${conversationId}`,
    harnessDisplayName: 'Codex',
    modelDisplayName: 'GPT',
    state: 'working',
    updatedAt: 1,
  };
}

function snapshot(conversationId: string): HarnessConversationSnapshot {
  return {
    binding: {
      id: conversationId,
      threadId: 'thread_1',
      title: `Task ${conversationId}`,
      harnessId: 'codex',
      nativeSessionId: null,
      selectedModelId: 'gpt',
      adapterVersion: null,
      state: 'working',
      lastSequence: 0,
      createdAt: 1,
      updatedAt: 1,
    },
    items: [],
    turns: [],
  };
}

test('active task selection follows the task conversation rather than any workspace identity', () => {
  const selected = selectActiveTask({
    activeTaskConversationId: 'task-conversation',
    readyByConversation: {
      'task-conversation': { sessionId: 'task-ready' },
      'workspace-conversation': { sessionId: 'workspace-ready' },
    },
    snapshots: {
      'task-conversation': snapshot('task-conversation'),
      'workspace-conversation': snapshot('workspace-conversation'),
    },
    tasks: [task('workspace-conversation'), task('task-conversation')],
  });

  assert.equal(selected.activeTask?.conversationId, 'task-conversation');
  assert.equal(selected.activeTaskSnapshot?.binding.id, 'task-conversation');
  assert.deepEqual(selected.activeTaskReady, { sessionId: 'task-ready' });
  assert.deepEqual(selectActiveTask({
    activeTaskConversationId: null,
    readyByConversation: {},
    snapshots: {},
    tasks: [task('task-conversation')],
  }), {
    activeTask: null,
    activeTaskReady: undefined,
    activeTaskSnapshot: undefined,
  });
});
