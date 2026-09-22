/**
 * T0 regression: native Codex child traffic is supported, never hangs or fails.
 *
 * No binary needed. Uses the real subagentTasks routing plus the real
 * launch profile against the captured repro fixture.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  CODEX_APP_SERVER_ARGS,
  CODEX_PROMPT_DELIVERY,
  CODEX_READY_TIMEOUT_MS,
} from '../src/harness-host/packs/codex/launchProfile.js';
import {
  consumeSubagentCapacityDiagnostic,
  createCodexSubagentTasks,
  registerThreadSpawn,
  routeSubagentNotification,
} from '../src/harness-host/packs/codex/subagentTasks.js';
import { mapItemStatus, mapItemToActivity } from '../src/harness-host/packs/codex/capabilities.js';
import { noteUnknownVendorEvent } from '../src/harness-host/unknownVendorEvent.js';

const ROOT = 'thread-root-t0';

function childSpawn(taskId: string): Record<string, unknown> {
  return {
    thread: {
      id: taskId,
      source: { subAgent: { thread_spawn: { parent_thread_id: ROOT, agent_nickname: taskId } } },
    },
  };
}

test('native Codex sub-agent support is not disabled by the launch profile', () => {
  assert.deepEqual(CODEX_APP_SERVER_ARGS, ['app-server']);
  assert.ok(!CODEX_APP_SERVER_ARGS.some((arg) => arg.includes('multi_agent=false')));
  assert.equal(CODEX_PROMPT_DELIVERY, 'in_command');
  assert.equal(CODEX_READY_TIMEOUT_MS, 30_000);
});

test('child announced outside an Exec turn never settles the parent turn', () => {
  const tasks = createCodexSubagentTasks();
  // spawnTurnId null: announced outside any Exec turn, so no durable anchor.
  const started = registerThreadSpawn(tasks, ROOT, childSpawn('child-outside-turn'), null);
  assert.equal(started, null, 'anchorless child must not emit a task event');
  for (const method of ['turn/started', 'turn/completed', 'item/completed', 'thread/closed']) {
    const route = routeSubagentNotification(tasks, ROOT, method, {
      threadId: 'child-outside-turn',
      turn: { status: 'completed' },
    });
    assert.equal(route.kind, 'drop', `${method} for an anchorless child must neutralize to drop`);
  }
  assert.equal(tasks.children.size, 0, 'an anchorless child must not consume routing capacity');
});

test('unknown vendor spawnAgent method is ignored, never a transcript failure', () => {
  const tasks = createCodexSubagentTasks();
  registerThreadSpawn(tasks, ROOT, childSpawn('child-spawn'), 'exec-turn-t0');
  // Unknown child method degrades to observable task progress, not a failure.
  const routed = routeSubagentNotification(tasks, ROOT, 'spawnAgent', { threadId: 'child-spawn' });
  assert.equal(routed.kind, 'task');
  if (routed.kind === 'task') assert.match(routed.task.type, /^task\./);
  // An unknown thread is neither child nor parent traffic.
  const neutral = routeSubagentNotification(tasks, ROOT, 'spawnAgent', { threadId: 'ghost' });
  assert.equal(neutral.kind, 'drop');
  // The collab-style tool call renders as benign activity, never failed.
  const activity = mapItemToActivity({ type: 'dynamicToolCall', tool: 'spawnAgent' } as never);
  assert.ok(activity?.label.includes('spawnAgent'));
  assert.equal(mapItemStatus('inProgress', false), 'started');
  assert.equal(mapItemStatus(undefined, true), 'succeeded');
  // Diagnostics logging must not throw or settle anything.
  assert.doesNotThrow(() => noteUnknownVendorEvent('codex', 'vendor_notification', 'spawnAgent'));
});

test('capacity tombstones expire and capacity diagnostics are rate limited', () => {
  let now = 0;
  const tasks = createCodexSubagentTasks(() => now);
  for (let index = 0; index < 64; index += 1) {
    assert.ok(registerThreadSpawn(tasks, ROOT, childSpawn(`child-${index}`), 'exec-turn-t0'));
  }
  routeSubagentNotification(tasks, ROOT, 'thread/closed', { threadId: 'child-0' });
  assert.ok(registerThreadSpawn(tasks, ROOT, childSpawn('child-64'), 'exec-turn-t0'));
  assert.equal(registerThreadSpawn(tasks, ROOT, childSpawn('child-0'), 'exec-turn-t0'), null);

  assert.equal(registerThreadSpawn(tasks, ROOT, childSpawn('child-65'), 'exec-turn-t0'), null);
  assert.equal(consumeSubagentCapacityDiagnostic(tasks), true);
  assert.equal(registerThreadSpawn(tasks, ROOT, childSpawn('child-66'), 'exec-turn-t0'), null);
  assert.equal(consumeSubagentCapacityDiagnostic(tasks), false);

  now += 1_000;
  assert.equal(registerThreadSpawn(tasks, ROOT, childSpawn('child-67'), 'exec-turn-t0'), null);
  assert.equal(consumeSubagentCapacityDiagnostic(tasks), true);

  now += 15 * 60 * 1_000;
  routeSubagentNotification(tasks, ROOT, 'thread/closed', { threadId: 'child-1' });
  assert.ok(
    registerThreadSpawn(tasks, ROOT, childSpawn('child-0'), 'exec-turn-t0'),
    'the expired tombstone must not reject a valid later child identity',
  );
});

test('T0 fixture shape: spawnAgent call then 3m44s of silence', () => {
  const raw = readFileSync(join(import.meta.dirname, 'fixtures/codex-spawn-agent-hang.json'), 'utf8');
  const fixture = JSON.parse(raw) as {
    frames: Array<{ params: { item?: { tool?: unknown; server?: unknown } } }>;
    silence: { noProgressMs: number };
    expectedLaunchArgsContain: string[];
  };
  assert.equal(fixture.frames.length, 2);
  assert.equal(fixture.frames[0]?.params.item?.tool, 'spawnAgent');
  assert.equal(fixture.frames[0]?.params.item?.server, null);
  assert.equal(fixture.silence.noProgressMs, 224_000);
  assert.deepEqual(fixture.expectedLaunchArgsContain, []);
});
