/**
 * Focused tests for the Live Host/background worker runtime modules.
 *
 * These sit below the full `VoxSession` integration tests: no providers, no
 * network, no audio engine. The goal is to pin the orchestration contracts that
 * make live routing, task state, worker execution, and speech formatting safe.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LiveHostController } from '../src/live/liveHostController.js';
import { classifyDelegation } from '../src/live/delegationClassifier.js';
import { formatTaskSpeech } from '../src/live/speechFormatter.js';
import { WorkerEventArbiter } from '../src/live/workerEventArbiter.js';
import type { LiveHostConversationState } from '../src/live/intent.js';
import { BackgroundWorkerRunner } from '../src/workers/backgroundWorkerRunner.js';
import { MergeCoordinator } from '../src/workers/mergeCoordinator.js';
import { createDefaultWorkerModelRouter, WorkerModelRouter } from '../src/workers/modelRouter.js';
import {
  planWorkerResources,
  ResourceLockManager,
} from '../src/workers/resourceLockManager.js';
import {
  type GitRunner,
  SessionWorkspaceManager,
} from '../src/workers/sessionWorkspaceManager.js';
import { TaskSupervisor } from '../src/workers/taskSupervisor.js';
import { WorkerPoolRunner } from '../src/workers/workerPoolRunner.js';
import { defaultConfig } from '../src/config.js';

const idleState: LiveHostConversationState = {
  mode: 'idle',
  activeTasks: [],
};

class FakeGitRunner implements GitRunner {
  commands: Array<{ repoRoot: string; args: readonly string[] }> = [];
  failNext = false;
  failWhen: ((args: readonly string[]) => boolean) | null = null;

  async run(repoRoot: string, args: readonly string[]): Promise<string> {
    this.commands.push({ repoRoot, args });
    if (this.failNext || this.failWhen?.(args)) {
      this.failNext = false;
      throw new Error('git failed');
    }
    if (args.join(' ') === 'rev-parse --abbrev-ref HEAD') return 'main\n';
    return '';
  }
}

async function until(cond: () => boolean, timeoutMs = 500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

test('TaskSupervisor projects bounded recent events with transition metadata', () => {
  const tasks = new TaskSupervisor();
  const created = tasks.start({
    title: 'Implement worker runtime',
    instruction: 'implement worker runtime',
    model: 'test-model',
  });
  const id = created.spec.id;

  for (let i = 0; i < 10; i += 1) {
    tasks.markRunning(id, 'planning', `step ${i}`, `detail ${i}`, {
      source: 'worker',
      toolName: i === 5 ? 'bash' : undefined,
    });
  }
  tasks.complete(id, 'done', 'verified', { source: 'worker', verification: 'typecheck' });

  const snapshot = tasks.get(id);
  assert.ok(snapshot);
  assert.equal(snapshot.state, 'completed');
  assert.equal(snapshot.phase, 'done');
  assert.equal(snapshot.recentEvents.length, 8);
  assert.equal(snapshot.recentEvents.at(-1)?.summary, 'done');
  assert.equal(snapshot.recentEvents.at(-1)?.source, 'worker');
  assert.equal(snapshot.recentEvents.at(-1)?.verification, 'typecheck');
  assert.ok(snapshot.recentEvents.every((event) => typeof event.ts === 'number'));
});

test('LiveHostController uses normalized model decisions for nuanced new work', async () => {
  const tasks = new TaskSupervisor();
  const controller = new LiveHostController({
    tasks,
    workerModel: () => 'test-model',
    decideWithModel: async () => ({
      intent: 'new_task',
      confidence: 0.91,
      spoken: 'Starting that.',
      workerInstruction: 'model refined instruction',
      needsWorker: true,
    }),
  });

  const result = await controller.route('please make the auth flow production ready', idleState);

  assert.equal(result.decision.intent, 'new_task');
  assert.equal(result.decision.needsWorker, true);
  assert.equal(result.task?.instruction, 'model refined instruction');
  assert.equal(tasks.snapshot().length, 1);
});

test('LiveHostController keeps normal status questions off the model path', async () => {
  const tasks = new TaskSupervisor();
  let calls = 0;
  const controller = new LiveHostController({
    tasks,
    workerModel: () => 'test-model',
    decideWithModel: async () => {
      calls += 1;
      return {
        intent: 'new_task',
        confidence: 0.1,
        workerInstruction: 'should not be used',
        needsWorker: true,
      };
    },
  });

  const result = await controller.route('what is the current status?', idleState);

  assert.equal(calls, 0);
  assert.equal(result.decision.intent, 'direct_answer');
  assert.equal(tasks.snapshot().length, 0);
});

test('LiveHostController routes casual chat without canned speech', async () => {
  const tasks = new TaskSupervisor();
  let calls = 0;
  const controller = new LiveHostController({
    tasks,
    workerModel: () => 'test-model',
    decideWithModel: async () => {
      calls += 1;
      return null;
    },
  });

  const result = await controller.route('hi how are you doing?', idleState);

  assert.equal(calls, 0);
  assert.equal(result.decision.intent, 'direct_answer');
  assert.equal(result.decision.spoken, undefined);
  assert.equal(tasks.snapshot().length, 0);
});

test('LiveHostController keeps obvious local controls off the model path', async () => {
  const tasks = new TaskSupervisor();
  let calls = 0;
  const controller = new LiveHostController({
    tasks,
    workerModel: () => 'test-model',
    decideWithModel: async () => {
      calls += 1;
      return null;
    },
  });

  const result = await controller.route('stop talking', idleState);

  assert.equal(calls, 0);
  assert.equal(result.decision.intent, 'stop_speaking');
});

test('DelegationClassifier keeps narrow work on the single-worker path', () => {
  const result = classifyDelegation('rename this variable in the auth file', idleState);

  assert.equal(result.mode, 'single_worker');
  assert.equal(result.planningRecommended, false);
  assert.equal(result.plannerBudgetMs, 0);
});

test('LiveHostController communicates latency for broad delegation candidates', async () => {
  const tasks = new TaskSupervisor();
  const controller = new LiveHostController({
    tasks,
    workerModel: () => 'test-model',
    decideWithModel: async () => null,
  });

  const result = await controller.route(
    're-architect the worker orchestration, speech scheduler, memory, worktree, merge, and protocol layers end to end',
    idleState,
  );

  assert.equal(result.decision.intent, 'new_task');
  assert.equal(result.decision.needsWorker, true);
  assert.equal(result.decision.delegation?.mode, 'multi_worker_candidate');
  assert.equal(result.decision.delegation?.planningRecommended, true);
  assert.equal(
    result.decision.spoken,
    'This is broad, so I am checking how to split it first.',
  );
  assert.equal(tasks.snapshot().length, 1);
});

test('WorkerModelRouter assigns default tool policy and workspace mode by role', () => {
  const config = defaultConfig();
  config.brain = 'anthropic';
  config.brainModel = 'claude-sonnet-4-6';
  const router = createDefaultWorkerModelRouter(config);

  const coder = router.resolve({ role: 'coder' });
  const verifier = router.resolve({ role: 'verifier' });

  assert.equal(coder.model.provider, 'anthropic');
  assert.equal(coder.model.model, 'claude-sonnet-4-6');
  assert.equal(coder.toolPolicy, 'write');
  assert.equal(coder.workspaceMode, 'temporary_worktree');
  assert.equal(verifier.toolPolicy, 'verify');
  assert.equal(verifier.model.reasoningEffort, 'low');
});

test('WorkerModelRouter supports per-role model overrides', () => {
  const router = new WorkerModelRouter(
    { provider: 'anthropic', model: 'claude-sonnet-4-6', reasoningEffort: 'medium' },
    {
      verifier: {
        model: { provider: 'openai', model: 'gpt-5.6-sol', reasoningEffort: 'low' },
        toolPolicy: 'verify',
      },
    },
  );

  const verifier = router.resolve({ role: 'verifier' });
  const coder = router.resolve({ role: 'coder' });

  assert.equal(verifier.model.provider, 'openai');
  assert.equal(verifier.model.model, 'gpt-5.6-sol');
  assert.equal(coder.model.provider, 'anthropic');
});

test('LiveHostController attaches worker model route metadata to created tasks', async () => {
  const tasks = new TaskSupervisor();
  const controller = new LiveHostController({
    tasks,
    workerModel: () => 'fallback-model',
    workerRoute: () => ({
      role: 'coder',
      model: { provider: 'openai', model: 'gpt-5.6-sol', reasoningEffort: 'high' },
      toolPolicy: 'write',
      workspaceMode: 'temporary_worktree',
    }),
    decideWithModel: async () => null,
  });

  const result = await controller.route('implement the auth fix', idleState);

  assert.equal(result.task?.model, 'gpt-5.6-sol');
  assert.equal(result.task?.workerRole, 'coder');
  assert.equal(result.task?.modelAssignment?.provider, 'openai');
  assert.equal(result.task?.toolPolicy, 'write');
});

test('BackgroundWorkerRunner completes queued work without blocking task creation', async () => {
  const tasks = new TaskSupervisor();
  const first = tasks.start({ title: 'First', instruction: 'first', model: 'test-model' });
  const second = tasks.start({ title: 'Second', instruction: 'second', model: 'test-model' });
  const order: string[] = [];

  const runner = new BackgroundWorkerRunner({
    tasks,
    execute: async ({ task, signal }) => {
      assert.equal(signal.aborted, false);
      order.push(task.id);
      return { ok: true, summary: `completed ${task.title}` };
    },
  });
  runner.start();

  await until(() => tasks.get(second.spec.id)?.state === 'completed');
  runner.stop();

  assert.deepEqual(order, [first.spec.id, second.spec.id]);
  assert.equal(tasks.get(first.spec.id)?.summary, 'completed First');
  assert.equal(tasks.get(second.spec.id)?.summary, 'completed Second');
});

test('BackgroundWorkerRunner aborts and restarts modified active work', async () => {
  const tasks = new TaskSupervisor();
  const task = tasks.start({ title: 'Change me', instruction: 'original', model: 'test-model' });
  let attempts = 0;

  const runner = new BackgroundWorkerRunner({
    tasks,
    execute: async ({ signal }) => {
      attempts += 1;
      if (attempts === 1) {
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return { ok: false, summary: 'aborted first attempt' };
      }
      return { ok: true, summary: 'completed modified work' };
    },
  });
  runner.start();

  await until(() => tasks.get(task.spec.id)?.state === 'running');
  tasks.modify(task.spec.id, 'modified instruction');
  await until(() => tasks.get(task.spec.id)?.state === 'completed');
  runner.stop();

  assert.equal(attempts, 2);
  assert.equal(tasks.get(task.spec.id)?.instruction, 'modified instruction');
  assert.equal(tasks.get(task.spec.id)?.summary, 'completed modified work');
});

test('WorkerPoolRunner defaults to one active worker', async () => {
  const tasks = new TaskSupervisor();
  const first = tasks.start({ title: 'First', instruction: 'first', model: 'm' });
  const second = tasks.start({ title: 'Second', instruction: 'second', model: 'm' });
  const activeSizes: number[] = [];
  const releases = new Map<string, () => void>();

  const runner = new WorkerPoolRunner({
    tasks,
    execute: async ({ task }) => {
      activeSizes.push(runner.activeCount);
      await new Promise<void>((resolve) => releases.set(task.id, resolve));
      return { ok: true, summary: `done ${task.title}` };
    },
  });
  runner.start();

  await until(() => runner.activeTaskIds().includes(first.spec.id));
  assert.deepEqual(runner.activeTaskIds(), [first.spec.id]);
  releases.get(first.spec.id)!();
  await until(() => runner.activeTaskIds().includes(second.spec.id));
  releases.get(second.spec.id)!();
  await until(() => tasks.get(second.spec.id)?.state === 'completed');

  assert.deepEqual(activeSizes, [1, 1]);
});

test('WorkerPoolRunner can execute queued tasks in parallel when capped above one', async () => {
  const tasks = new TaskSupervisor();
  const first = tasks.start({ title: 'First', instruction: 'first', model: 'm' });
  const second = tasks.start({ title: 'Second', instruction: 'second', model: 'm' });
  const releases = new Map<string, () => void>();

  const runner = new WorkerPoolRunner({
    tasks,
    maxWorkers: 2,
    execute: async ({ task }) => {
      await new Promise<void>((resolve) => releases.set(task.id, resolve));
      return { ok: true, summary: `done ${task.title}` };
    },
  });
  runner.start();

  await until(() => runner.activeCount === 2);
  assert.deepEqual(new Set(runner.activeTaskIds()), new Set([first.spec.id, second.spec.id]));
  releases.get(first.spec.id)!();
  releases.get(second.spec.id)!();
  await until(() => tasks.get(second.spec.id)?.state === 'completed');
});

test('WorkerPoolRunner honors resource locks before launching conflicting tasks', async () => {
  const tasks = new TaskSupervisor();
  const first = tasks.start({ title: 'First', instruction: 'first', model: 'm' });
  const second = tasks.start({ title: 'Second', instruction: 'second', model: 'm' });
  const releases = new Map<string, () => void>();
  const runner = new WorkerPoolRunner({
    tasks,
    maxWorkers: 2,
    planResources: () => [{ kind: 'workspace', id: 'repo', mode: 'write' }],
    execute: async ({ task }) => {
      await new Promise<void>((resolve) => releases.set(task.id, resolve));
      return { ok: true, summary: `done ${task.title}` };
    },
  });
  runner.start();

  await until(() => runner.activeTaskIds().includes(first.spec.id));
  assert.deepEqual(runner.activeTaskIds(), [first.spec.id]);
  assert.equal(tasks.get(second.spec.id)?.state, 'queued');

  releases.get(first.spec.id)!();
  await until(() => runner.activeTaskIds().includes(second.spec.id));
  releases.get(second.spec.id)!();
  await until(() => tasks.get(second.spec.id)?.state === 'completed');
});

test('speech formatter speaks terminal task events and stays silent for running progress', () => {
  const tasks = new TaskSupervisor();
  const task = tasks.start({ title: 'Ship it', instruction: 'ship it', model: 'test-model' });
  tasks.markRunning(task.spec.id, 'editing', 'using bash', 'npm test', { source: 'tool' });
  const running = tasks.get(task.spec.id);
  assert.ok(running);
  const runningEvent = running.recentEvents.at(-1);
  assert.ok(runningEvent);
  assert.equal(formatTaskSpeech({ task: running, event: runningEvent }).line, null);

  tasks.complete(task.spec.id, 'verified and complete', 'typecheck passed', {
    source: 'worker',
  });
  const done = tasks.get(task.spec.id);
  assert.ok(done);
  const doneEvent = done.recentEvents.at(-1);
  assert.ok(doneEvent);
  const formatted = formatTaskSpeech({ task: done, event: doneEvent });
  assert.equal(formatted.purpose, 'final_result');
  assert.match(formatted.line ?? '', /^Done:/);
});

test('WorkerEventArbiter coalesces multiple completed tasks into one speech intent', () => {
  const tasks = new TaskSupervisor();
  const first = tasks.start({ title: 'First', instruction: 'first', model: 'test-model' });
  const second = tasks.start({ title: 'Second', instruction: 'second', model: 'test-model' });
  tasks.complete(first.spec.id, 'first complete');
  tasks.complete(second.spec.id, 'second complete');

  const firstSnapshot = tasks.get(first.spec.id);
  const secondSnapshot = tasks.get(second.spec.id);
  assert.ok(firstSnapshot);
  assert.ok(secondSnapshot);
  const arbiter = new WorkerEventArbiter();
  const intents = arbiter.arbitrate([
    { task: firstSnapshot, event: firstSnapshot.recentEvents.at(-1)! },
    { task: secondSnapshot, event: secondSnapshot.recentEvents.at(-1)! },
  ]);

  assert.equal(intents.length, 1);
  assert.equal(intents[0].kind, 'worker_result');
  assert.equal(intents[0].reason, 'aggregate');
  assert.equal(intents[0].line, '2 background tasks finished.');
});

test('WorkerEventArbiter prioritizes blockers over results in mixed event bursts', () => {
  const tasks = new TaskSupervisor();
  const blocker = tasks.start({ title: 'Blocked', instruction: 'blocked', model: 'test-model' });
  const done = tasks.start({ title: 'Done', instruction: 'done', model: 'test-model' });
  tasks.block(blocker.spec.id, 'missing API key');
  tasks.complete(done.spec.id, 'complete');

  const blockerSnapshot = tasks.get(blocker.spec.id);
  const doneSnapshot = tasks.get(done.spec.id);
  assert.ok(blockerSnapshot);
  assert.ok(doneSnapshot);
  const intents = new WorkerEventArbiter().arbitrate([
    { task: doneSnapshot, event: doneSnapshot.recentEvents.at(-1)! },
    { task: blockerSnapshot, event: blockerSnapshot.recentEvents.at(-1)! },
  ]);

  assert.equal(intents.length, 1);
  assert.equal(intents[0].kind, 'worker_blocker');
  assert.equal(intents[0].reason, 'blocker');
  assert.match(intents[0].line ?? '', /blocked/i);
});

test('WorkerEventArbiter keeps permission task events visual-only', () => {
  const tasks = new TaskSupervisor();
  const task = tasks.start({ title: 'Needs approval', instruction: 'run command', model: 'm' });
  tasks.waitForPermission(task.spec.id, 'bash', 'rm -rf tmp', { source: 'permission' });
  const snapshot = tasks.get(task.spec.id);
  assert.ok(snapshot);

  const intents = new WorkerEventArbiter().arbitrate([
    { task: snapshot, event: snapshot.recentEvents.at(-1)! },
  ]);

  assert.equal(intents.length, 1);
  assert.equal(intents[0].kind, 'permission');
  assert.equal(intents[0].visualOnly, true);
  assert.equal(intents[0].line, null);
});

test('WorkerEventArbiter suppresses duplicate cancel confirmations', () => {
  const tasks = new TaskSupervisor();
  const task = tasks.start({ title: 'Cancel me', instruction: 'cancel me', model: 'm' });
  tasks.cancel(task.spec.id);
  const snapshot = tasks.get(task.spec.id);
  assert.ok(snapshot);

  const intents = new WorkerEventArbiter().arbitrate(
    [{ task: snapshot, event: snapshot.recentEvents.at(-1)! }],
    { suppressCancelledTaskId: task.spec.id },
  );

  assert.deepEqual(intents, []);
});

test('SessionWorkspaceManager creates session and worker worktrees with scoped branches', async () => {
  const git = new FakeGitRunner();
  const manager = new SessionWorkspaceManager({
    worktreeRoot: '/tmp/exec-test-worktrees',
    git,
    now: () => 123,
  });

  const session = await manager.createSessionWorkspace({
    sessionId: 'Session A',
    repoRoot: '/repo',
  });
  const worker = await manager.createWorkerWorkspace({
    session,
    workerId: 'Worker 1',
    taskId: 'Task 1',
  });

  assert.equal(session.sessionId, 'session-a');
  assert.equal(session.baseBranch, 'main');
  assert.equal(session.sessionBranch, 'exec/session/session-a');
  assert.equal(session.createdAt, 123);
  assert.equal(worker.branch, 'exec/worker/session-a/worker-1');
  assert.equal(worker.parentSessionBranch, 'exec/session/session-a');
  assert.equal(manager.pendingWorkerWorkspaces().length, 1);
  assert.deepEqual(git.commands.map((cmd) => cmd.args.slice(0, 4)), [
    ['rev-parse', '--abbrev-ref', 'HEAD'],
    ['worktree', 'add', '-B', 'exec/session/session-a'],
    ['worktree', 'add', '-B', 'exec/worker/session-a/worker-1'],
  ]);
});

test('SessionWorkspaceManager cleans temporary worker worktrees and records failures', async () => {
  const git = new FakeGitRunner();
  const manager = new SessionWorkspaceManager({
    worktreeRoot: '/tmp/exec-test-worktrees',
    git,
  });
  const session = await manager.createSessionWorkspace({
    sessionId: 's1',
    repoRoot: '/repo',
    baseBranch: 'main',
  });
  await manager.createWorkerWorkspace({ session, workerId: 'w1', taskId: 't1' });

  const cleaned = await manager.cleanupWorkerWorkspace('/repo', 'w1');
  assert.equal(cleaned?.cleanupState, 'cleaned');
  assert.equal(manager.pendingWorkerWorkspaces().length, 0);
  assert.deepEqual(git.commands.at(-2)?.args.slice(0, 3), ['worktree', 'remove', '--force']);
  assert.deepEqual(git.commands.at(-1)?.args, ['branch', '-D', 'exec/worker/s1/w1']);

  await manager.createWorkerWorkspace({ session, workerId: 'w2', taskId: 't2' });
  git.failNext = true;
  const failed = await manager.cleanupWorkerWorkspace('/repo', 'w2');
  assert.equal(failed?.cleanupState, 'failed');
  assert.equal(manager.pendingWorkerWorkspaces().length, 1);
});

test('MergeCoordinator serializes worker merges into the session branch', async () => {
  const git = new FakeGitRunner();
  const cleaned: string[] = [];
  const coordinator = new MergeCoordinator({
    git,
    cleanupWorkerWorkspace: async (_repoRoot, workerId) => {
      cleaned.push(workerId);
      return null;
    },
  });
  const session = {
    sessionId: 's1',
    repoRoot: '/repo',
    baseBranch: 'main',
    sessionBranch: 'exec/session/s1',
    sessionWorktreePath: '/tmp/session',
    createdAt: 1,
  };
  const workerA = {
    workerId: 'w1',
    taskId: 't1',
    branch: 'exec/worker/s1/w1',
    path: '/tmp/w1',
    parentSessionBranch: 'exec/session/s1',
    cleanupState: 'pending' as const,
  };
  const workerB = {
    ...workerA,
    workerId: 'w2',
    taskId: 't2',
    branch: 'exec/worker/s1/w2',
    path: '/tmp/w2',
  };

  const [first, second] = await Promise.all([
    coordinator.merge({ session, worker: workerA }),
    coordinator.merge({ session, worker: workerB }),
  ]);

  assert.equal(first.state, 'merged');
  assert.equal(second.state, 'merged');
  assert.deepEqual(cleaned, ['w1', 'w2']);
  assert.deepEqual(
    git.commands
      .filter((command) => command.args[0] === 'merge' && command.args[1] !== '--abort')
      .map((command) => command.args.at(-1)),
    ['exec/worker/s1/w1', 'exec/worker/s1/w2'],
  );
});

test('MergeCoordinator aborts conflicts and hides AI-written conflict handling from users', async () => {
  const git = new FakeGitRunner();
  git.failWhen = (args) => args[0] === 'merge' && args[1] === '--no-ff';
  const cleaned: string[] = [];
  const coordinator = new MergeCoordinator({
    git,
    cleanupWorkerWorkspace: async (_repoRoot, workerId) => {
      cleaned.push(workerId);
      return null;
    },
  });

  const outcome = await coordinator.merge({
    session: {
      sessionId: 's1',
      repoRoot: '/repo',
      baseBranch: 'main',
      sessionBranch: 'exec/session/s1',
      sessionWorktreePath: '/tmp/session',
      createdAt: 1,
    },
    worker: {
      workerId: 'w1',
      taskId: 't1',
      branch: 'exec/worker/s1/w1',
      path: '/tmp/w1',
      parentSessionBranch: 'exec/session/s1',
      cleanupState: 'pending',
    },
  });

  assert.equal(outcome.state, 'discarded');
  assert.equal(outcome.conflictHandled, true);
  assert.equal(outcome.userActionRequired, false);
  assert.deepEqual(cleaned, ['w1']);
  assert.ok(git.commands.some((command) => command.args.join(' ') === 'merge --abort'));
});

test('ResourceLockManager allows concurrent readers and blocks workspace writers', () => {
  const locks = new ResourceLockManager({ now: () => 10 });
  const read = [{ kind: 'workspace' as const, id: 'repo', mode: 'read' as const }];
  const write = [{ kind: 'workspace' as const, id: 'repo', mode: 'write' as const }];

  const first = locks.acquire('reader-1', read);
  const second = locks.acquire('reader-2', read);
  const writer = locks.acquire('writer', write);

  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(writer.ok, false);
  if (!writer.ok) {
    assert.equal(writer.conflicts.length, 2);
    assert.equal(writer.conflicts[0].heldResource.mode, 'read');
  }
});

test('ResourceLockManager releases by owner before granting a conflicting writer', () => {
  const locks = new ResourceLockManager();
  const read = [{ kind: 'workspace' as const, id: 'repo', mode: 'read' as const }];
  const write = [{ kind: 'workspace' as const, id: 'repo', mode: 'write' as const }];

  locks.acquire('reader', read);
  assert.equal(locks.acquire('writer', write).ok, false);
  locks.releaseOwner('reader');
  assert.equal(locks.acquire('writer', write).ok, true);
});

test('planWorkerResources scopes write workers to paths when available', () => {
  const resources = planWorkerResources({
    workspaceId: 'repo',
    toolPolicy: 'write',
    paths: ['src/a.ts', 'src/b.ts'],
  });

  assert.deepEqual(resources, [
    { kind: 'path', id: 'src/a.ts', mode: 'write' },
    { kind: 'path', id: 'src/b.ts', mode: 'write' },
  ]);
});

test('ResourceLockManager treats same path writes and commands as exclusive', () => {
  const locks = new ResourceLockManager();
  assert.equal(
    locks.acquire('writer-1', [{ kind: 'path', id: 'src/a.ts', mode: 'write' }]).ok,
    true,
  );
  assert.equal(
    locks.acquire('writer-2', [{ kind: 'path', id: 'src/a.ts', mode: 'write' }]).ok,
    false,
  );
  assert.equal(
    locks.acquire('writer-3', [{ kind: 'path', id: 'src/b.ts', mode: 'write' }]).ok,
    true,
  );

  const verifier = planWorkerResources({
    workspaceId: 'repo',
    toolPolicy: 'verify',
    commands: ['npm test'],
  });
  assert.equal(locks.acquire('verifier-1', verifier).ok, true);
  assert.equal(locks.acquire('verifier-2', verifier).ok, false);
});
