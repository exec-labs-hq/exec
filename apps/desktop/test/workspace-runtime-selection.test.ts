import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { selectActiveTask } from '../ui/features/tasks/model/selectActiveTask.js';
import type { HarnessConversationSnapshot } from '../ui/entities/harness/model/conversation.js';
import type { TaskSummary } from '../ui/entities/harness/model/tasks.js';

const conversationCoreSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleConversationCore.ts', import.meta.url), 'utf8');
const documentRuntimeSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleDocumentRuntime.ts', import.meta.url), 'utf8');
const taskSelectorSource = readFileSync(
  new URL('../ui/features/tasks/model/selectActiveTask.ts', import.meta.url),
  'utf8',
);
const refreshSource = readFileSync(
  new URL('../ui/features/conversations/runtime/useConversationListRefresh.ts', import.meta.url),
  'utf8',
);
const taskPublicPortSource = readFileSync(new URL('../ui/features/tasks/public.ts', import.meta.url), 'utf8');
const conversationsPublicPortSource = readFileSync(
  new URL('../ui/features/conversations/public.ts', import.meta.url),
  'utf8',
);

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

test('root consumes final task selection and durable-list invalidation ports', () => {
  assert.match(taskPublicPortSource, /selectActiveTask.*model\/selectActiveTask/);
  assert.match(conversationsPublicPortSource, /useConversationListRefresh.*runtime\/useConversationListRefresh/);
  assert.match(conversationCoreSource, /const activeTask = selectActiveTask\([\s\S]*?activeTaskConversationId: root\.taskRuntimeState\.activeTaskConversationId/);
  assert.match(conversationCoreSource, /const \{ conversationsVersion, invalidateConversationList \} = useConversationListRefresh\([\s\S]*?root\.harnessConversationStates/);
  assert.match(documentRuntimeSource, /useWorkspaceTabLifecycle\([\s\S]*?invalidateConversationList: conversation\.invalidateConversationList,/);
  assert.doesNotMatch(conversationCoreSource, /const \[conversationsVersion, setConversationsVersion\]/);
  assert.doesNotMatch(conversationCoreSource, /const activeTask = root\.taskRuntimeState\.activeTaskConversationId/);
});

test('conversation refresh invalidates only durable page one rather than reordering rows locally', () => {
  assert.match(taskSelectorSource, /activeTaskConversationId/);
  assert.doesNotMatch(taskSelectorSource, /activeThreadId|WorkspaceTab/);
  assert.match(refreshSource, /useEffect\(\(\) => \{\s+invalidateConversationList\(\);\s+\}, \[harnessConversationStates, invalidateConversationList\]\)/);
  assert.doesNotMatch(refreshSource, /mergeAppend|mergeRefresh|\.sort\(|ConversationListItem/);
});
