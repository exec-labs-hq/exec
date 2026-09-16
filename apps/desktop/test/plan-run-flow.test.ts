/**
 * Runtime contracts for the irreversible implementation-admission sequence.
 *
 * These use injectable ports rather than source-string ordering. They prove
 * the calls that a person experiences and remain valid if the UI composition
 * root extracts or rearranges helpers.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  admitPlanImplementation,
  ImplementationWorkspaceUnavailableError,
  type ImplementationThread,
  type PlanImplementationAdmissionPorts,
} from '../ui/features/plans/workspace/implementation-admission.js';
import {
  buildPlanImplementationPrompt,
  planImplementationDirectory,
  planImplementationPath,
  planTaskIds,
  type PlanImplementationRequest,
} from '../ui/features/plans/model/implementation.js';
import type { RemotePlan } from '../ui/features/plans/model/plan-types.js';

interface TestThread extends ImplementationThread {
  title: string;
}

const plan: RemotePlan = {
  id: 'plan_1',
  organizationId: 'org_1',
  cloudRepositoryId: 'repo_1',
  ownerUserId: 'user_1',
  title: 'Make planning reliable',
  slug: 'make-planning-reliable',
  status: 'planning',
  priority: 'high',
  branch: 'main',
  confirmedPlanRevisionId: 'revision_1',
  version: 1,
  createdAt: '2026-08-31T00:00:00Z',
  updatedAt: '2026-08-31T00:00:00Z',
  repositoryName: 'Exec',
  canonicalRemote: 'github.com/exec/exec',
  repositoryOrigin: 'remote',
};

function implementationRequest(): PlanImplementationRequest {
  return {
    plan,
    confirmedPlanBody: '# Confirmed plan\n\nMake planning reliable end to end.\n',
    confirmedPlanRevisionId: 'revision_1',
    harnessId: 'codex',
    modelId: 'gpt-5.6',
  };
}

function admissionHarness(options: {
  failFirstMaterialization?: boolean;
  failPreparation?: boolean;
  failFirstSession?: boolean;
  failFirstSend?: boolean;
  unavailable?: boolean;
} = {}): {
  events: string[];
  ports: PlanImplementationAdmissionPorts<TestThread>;
} {
  const events: string[] = [];
  let existing: TestThread | null = null;
  let materializations = 0;
  let sessions = 0;
  let liveSessions = 0;
  let sends = 0;
  const created: TestThread = {
    id: 'thread_1',
    worktreePath: '/tmp/implementation-worktree',
    title: plan.title,
  };
  return {
    events,
    ports: {
      resolveExistingWorktree: async (planId) => {
        events.push(`resolve:${planId}`);
        if (options.unavailable) return "unavailable";
        return existing;
      },
      createWorktree: async () => {
        events.push('create');
        return created;
      },
      hasActiveSession: async (thread) => {
        events.push(`active?:${thread.id}`);
        return liveSessions > 0;
      },
      claimWorktree: async (thread, revisionId) => {
        events.push(`claim:${thread.id}:${revisionId}`);
        existing = thread;
      },
      materializeSnapshot: async (thread, revisionId, body) => {
        materializations += 1;
        events.push(`materialize:${thread.id}:${revisionId}:${body}`);
        if (options.failFirstMaterialization && materializations === 1) {
          throw new Error('snapshot materialization failed');
        }
      },
      prepareTaskDeclaration: async (thread) => {
        events.push(`prepare-task:${thread.id}`);
        if (options.failPreparation) throw new Error('task declaration preparation failed');
      },
      createSession: async (thread) => {
        sessions += 1;
        events.push(`session:${thread.id}`);
        if (options.failFirstSession && sessions === 1) throw new Error('session creation failed');
        // Only a session that actually came up is live, which is what makes a
        // retry after a failed create legal.
        liveSessions += 1;
        return { id: 'session_1', harnessId: 'codex', modelId: 'gpt-5.6' };
      },
      sendFirstRequest: async (session, prompt) => {
        sends += 1;
        events.push(`send:${session.id}:${prompt}`);
        if (options.failFirstSend && sends === 1) throw new Error('first send failed');
      },
      closeSession: async (sessionId) => {
        liveSessions -= 1;
        events.push(`close:${sessionId}`);
      },
      openWorkspace: (thread, session, { fresh }) => {
        events.push(`open:${thread.id}:${session.id}:${fresh ? 'fresh' : 'reuse'}`);
      },
      nameWorkspaceChat: (sessionId, title) => {
        events.push(`name:${sessionId}:${title}`);
      },
      buildPrompt: (request) => {
        events.push(`prompt:${request.confirmedPlanRevisionId}`);
        return 'implementation prompt';
      },
    },
  };
}

test('implementation admission materializes before session creation and opens only after the first request', async () => {
  const { events, ports } = admissionHarness();

  const admitted = await admitPlanImplementation(implementationRequest(), ports);

  assert.equal(admitted.reusedWorktree, false);
  assert.deepEqual(events, [
    'resolve:plan_1',
    'create',
    'claim:thread_1:revision_1',
    'materialize:thread_1:revision_1:# Confirmed plan\n\nMake planning reliable end to end.\n',
    'prepare-task:thread_1',
    'session:thread_1',
    'prompt:revision_1',
    'send:session_1:implementation prompt',
    'open:thread_1:session_1:fresh',
    'name:session_1:Make planning reliable',
  ]);
});

test('a failed first send closes only its empty session and a retry reuses the claimed worktree', async () => {
  const { events, ports } = admissionHarness({ failFirstSend: true });
  const request = implementationRequest();

  await assert.rejects(() => admitPlanImplementation(request, ports), /first send failed/);
  assert.deepEqual(events.slice(0, 9), [
    'resolve:plan_1',
    'create',
    'claim:thread_1:revision_1',
    'materialize:thread_1:revision_1:# Confirmed plan\n\nMake planning reliable end to end.\n',
    'prepare-task:thread_1',
    'session:thread_1',
    'prompt:revision_1',
    'send:session_1:implementation prompt',
    'close:session_1',
  ]);

  events.length = 0;
  const retried = await admitPlanImplementation(request, ports);
  assert.equal(retried.reusedWorktree, true);
  assert.deepEqual(events, [
    'resolve:plan_1',
    'active?:thread_1',
    'claim:thread_1:revision_1',
    'materialize:thread_1:revision_1:# Confirmed plan\n\nMake planning reliable end to end.\n',
    'prepare-task:thread_1',
    'session:thread_1',
    'prompt:revision_1',
    'send:session_1:implementation prompt',
    'open:thread_1:session_1:reuse',
    'name:session_1:Make planning reliable',
  ]);
  assert.equal(events.includes('create'), false, 'a retry must not create a second worktree');
});

test('a failed snapshot materialization leaves one claimed worktree that a retry reuses', async () => {
  const { events, ports } = admissionHarness({ failFirstMaterialization: true });
  const request = implementationRequest();

  await assert.rejects(() => admitPlanImplementation(request, ports), /snapshot materialization failed/);
  assert.deepEqual(events, [
    'resolve:plan_1',
    'create',
    'claim:thread_1:revision_1',
    'materialize:thread_1:revision_1:# Confirmed plan\n\nMake planning reliable end to end.\n',
  ]);

  events.length = 0;
  const retried = await admitPlanImplementation(request, ports);
  assert.equal(retried.reusedWorktree, true);
  assert.equal(events.includes('create'), false, 'a retry after a snapshot failure must reuse its worktree');
});

test('a failed session creation leaves one claimed worktree that a retry reuses', async () => {
  const { events, ports } = admissionHarness({ failFirstSession: true });
  const request = implementationRequest();

  await assert.rejects(() => admitPlanImplementation(request, ports), /session creation failed/);
  assert.ok(events.includes('create'));
  assert.ok(events.includes('session:thread_1'));

  events.length = 0;
  const retried = await admitPlanImplementation(request, ports);
  assert.equal(retried.reusedWorktree, true);
  assert.equal(events.includes('create'), false, 'a retry after session creation fails must reuse its worktree');
});

test('a run is not admitted when stale-task cleanup or its ignore rule cannot be prepared', async () => {
  const { events, ports } = admissionHarness({ failPreparation: true });

  await assert.rejects(
    () => admitPlanImplementation(implementationRequest(), ports),
    /task declaration preparation failed/,
  );
  assert.equal(
    events.some((event) => event.startsWith('session:')),
    false,
    'a new agent must not start while a previous agent declaration may still be visible',
  );
  assert.equal(
    events.some((event) => event.startsWith('send:')),
    false,
    'the prompt must not tell an agent to write a declaration file whose ignore rule was not installed',
  );
});

test('a plan cannot admit a second implementation session while its first one is still active', async () => {
  const { events, ports } = admissionHarness();
  const request = implementationRequest();

  await admitPlanImplementation(request, ports);
  await assert.rejects(
    () => admitPlanImplementation(request, ports),
    /already has an active implementation session/i,
  );
  assert.equal(
    events.filter((event) => event.startsWith('session:')).length,
    1,
    'the one-run-per-plan contract must be enforced, not inferred from a worktree claim',
  );
});

test('an unavailable saved workspace stops admission before a new worktree is created', async () => {
  const { events, ports } = admissionHarness({ unavailable: true });

  await assert.rejects(
    () => admitPlanImplementation(implementationRequest(), ports),
    ImplementationWorkspaceUnavailableError,
  );
  assert.deepEqual(events, ['resolve:plan_1']);
});

test('the first coding request names a revision-keyed isolated snapshot without duplicating the plan body', () => {
  const confirmedPlanBody = '# Confirmed plan\n\nMake planning reliable end to end.\n\n' + 'A'.repeat(10_000);
  const request = { ...implementationRequest(), confirmedPlanBody };
  const prompt = buildPlanImplementationPrompt(request);
  const directory = '.exec/plans/make-planning-reliable/implementation-snapshots/revision_1/';
  const path = `${directory}plan.md`;

  assert.equal(planImplementationDirectory(plan.slug, 'revision_1'), directory);
  assert.equal(planImplementationPath(plan.slug, 'revision_1'), path);
  assert.match(prompt, /Plan title: Make planning reliable/);
  assert.match(prompt, /Brief: The user requested an end-to-end implementation for Make planning reliable end to end\./);
  assert.match(prompt, /Confirmed revision: revision_1/);
  assert.ok(prompt.includes(path));
  assert.match(prompt, /End-to-end trajectory:/);
  assert.match(prompt, /Do not edit the snapshot/);
  assert.doesNotMatch(prompt, /# Confirmed plan/);
  // The real invariant is that the plan body is referenced, never inlined. The
  // byte cap is the blunt guard behind it; it rose from 1024 when the prompt
  // gained the current-task contract, which is a fixed cost, not a growing one.
  assert.ok(Buffer.byteLength(prompt, 'utf8') < 1_600, 'the durable coding prompt must stay small');
});

test('the first coding request tells the agent how to declare its current task', () => {
  const confirmedPlanBody = [
    '# Confirmed plan',
    '<!-- exec:task=T1 --> - [ ] First',
    '<!-- exec:task=T2 --> - [ ] Second',
    '<!-- exec:task=V1 --> - [ ] Verify',
  ].join('\n');
  const prompt = buildPlanImplementationPrompt({ ...implementationRequest(), confirmedPlanBody });

  assert.ok(prompt.includes('.exec/plans/make-planning-reliable/progress/current-task'));
  assert.match(prompt, /Ids: T1, T2, V1\./);
  assert.match(prompt, /Status is `working` or `blocked`/);
  assert.match(prompt, /Not committed/);
});

test('a plan with many tasks cannot inflate the durable prompt without bound', () => {
  const confirmedPlanBody = Array.from(
    { length: 200 },
    (_, index) => `<!-- exec:task=T${index + 1} --> - [ ] Task ${index + 1}`,
  ).join('\n');
  const prompt = buildPlanImplementationPrompt({ ...implementationRequest(), confirmedPlanBody });

  assert.equal(planTaskIds(confirmedPlanBody).length, 200);
  assert.match(prompt, /, \.\.\.\./);
  assert.ok(Buffer.byteLength(prompt, 'utf8') < 1_600, 'a long checklist must not grow the prompt');
});
