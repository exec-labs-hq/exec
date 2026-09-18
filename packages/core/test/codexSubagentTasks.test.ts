import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createCodexSubagentTasks,
  registerThreadSpawn,
  routeSubagentNotification,
} from '../src/harness-host/packs/codex/subagentTasks.js';

const ROOT_THREAD_ID = 'root-thread';
const SPAWN_TURN_ID = 'exec-parent-turn';

function threadSpawn(taskId: string): Record<string, unknown> {
  return {
    thread: {
      id: taskId,
      source: {
        subAgent: {
          thread_spawn: {
            parent_thread_id: ROOT_THREAD_ID,
            agent_nickname: taskId,
          },
        },
      },
    },
  };
}

test('subagent admission retains live tasks and suppresses a 65th child', () => {
  const tasks = createCodexSubagentTasks();
  for (let index = 0; index < 64; index += 1) {
    const taskId = `child-${index}`;
    assert.equal(
      registerThreadSpawn(tasks, ROOT_THREAD_ID, threadSpawn(taskId), SPAWN_TURN_ID)?.type,
      'task.started',
    );
  }

  assert.equal(tasks.children.size, 64);
  assert.equal(
    registerThreadSpawn(tasks, ROOT_THREAD_ID, threadSpawn('child-64'), SPAWN_TURN_ID),
    null,
    'the 65th live child must not displace a working task',
  );
  assert.equal(
    routeSubagentNotification(tasks, ROOT_THREAD_ID, 'turn/started', { threadId: 'child-64' }).kind,
    'drop',
    'traffic for a rejected child must not fall through to the parent transcript',
  );
  assert.equal(tasks.children.has('child-0'), true, 'a live task remains visible');

  const terminal = routeSubagentNotification(
    tasks,
    ROOT_THREAD_ID,
    'thread/closed',
    { threadId: 'child-0' },
  );
  assert.equal(terminal.kind, 'task');
  assert.equal(tasks.children.get('child-0')?.terminal, true);

  assert.equal(
    registerThreadSpawn(tasks, ROOT_THREAD_ID, threadSpawn('child-65'), SPAWN_TURN_ID)?.type,
    'task.started',
    'a terminal task can make room for a newly discovered child',
  );
  assert.equal(tasks.children.size, 64);
  assert.equal(tasks.children.has('child-0'), false, 'only a terminal task is evicted');
  assert.equal(tasks.children.has('child-1'), true, 'other live tasks remain visible');
  assert.equal(tasks.children.has('child-65'), true);
  assert.equal(
    routeSubagentNotification(tasks, ROOT_THREAD_ID, 'turn/started', { threadId: 'child-0' }).kind,
    'drop',
    'late traffic for an evicted terminal child stays out of the parent transcript',
  );
});
