/**
 * Plan turns are read-only and their returned Markdown is applied explicitly.
 * Stop, failure, and an uncontrolled session therefore have no file state to
 * restore. These tests protect that simpler ownership boundary.
 */
import assert from 'node:assert/strict';
import test, { mock, type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

const browser = new Window();
Object.assign(globalThis, { window: browser, document: browser.document });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASELINE = '# Ledger\n\nThe ledger must survive a restart.\n';
const AGENT_OUTPUT = `${BASELINE}\n## Rollout risks\n\nNo batch boundary.\n`;

/** Ordered log of everything that touched the outside world. */
let events: string[] = [];
let diskBody = BASELINE;
/** Set by the test that proves a session we cannot close is not a stop. */
let closeFails = false;
/** Set by the test that proves an unstarted turn keeps the person's words. */
let sessionFails = false;
/** Holds session creation open, so a test can act during the await that creates it. */
let sessionGate: { promise: Promise<void>; open: () => void } | null = null;
/** Reads whether the mounted surface currently reports itself locked. */
let observeLocked: (() => boolean) | null = null;
/** The live harness listener, so a test can end a turn abnormally. */
let harnessListener: ((envelope: unknown) => void) | null = null;

/** End the running turn the way a failing agent would. */
function emitTurnError(): void {
  harnessListener?.({ sessionId: 'session_1', event: { kind: 'error' } });
}

/** End the running turn the way an agent that finished its work would. */
function emitTurnCompleted(body = AGENT_OUTPUT): void {
  harnessListener?.({
    sessionId: 'session_1',
    event: { kind: 'message_completed', itemId: 'message_1', text: body },
  });
  harnessListener?.({ sessionId: 'session_1', event: { kind: 'turn', status: 'completed' } });
}

/** A gate the test opens to let session creation finish. */
function holdSessionCreation(): () => void {
  let open = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    open = () => resolve();
  });
  sessionGate = { promise, open };
  return open;
}

/** Let every queued microtask and timer settle. */
async function settle(): Promise<void> {
  await new Promise((resolve) => browser.setTimeout(resolve, 0));
}

async function waitForEvent(expected: string): Promise<void> {
  for (let attempt = 0; attempt < 20 && !events.includes(expected); attempt += 1) {
    await settle();
  }
  assert.ok(events.includes(expected), `expected ${expected}: ${JSON.stringify(events)}`);
}

/**
 * Wait for a turn to finish, but not forever. A build that strands the turn is
 * exactly what these tests are for, and it should fail on an assertion that
 * names the problem rather than by hanging until the runner gives up.
 */
async function settleTurn(running: Promise<unknown>): Promise<void> {
  await Promise.race([running, new Promise((resolve) => browser.setTimeout(resolve, 100))]);
  await settle();
}

// `exports` is the current option name; the installed @types/node still
// describes the deprecated `namedExports`, hence the cast.
mock.module('../ui/features/goals/api/disk.js', {
  exports: {
    execReadPlan: async () => {
      events.push(`read:${diskBody === BASELINE ? 'baseline' : 'agent'}`);
      return { body: diskBody, digest: diskBody === BASELINE ? 'digest_base' : 'digest_agent' };
    },
    execWritePlan: async (_planId: string, body: string, expected: string | null) => {
      events.push(
        `write:${body === BASELINE ? 'baseline' : 'agent'}:expected=${expected}:locked=${observeLocked?.() ?? false}`,
      );
      // Mirror the native precondition exactly. A null expected digest is
      // create-only, not permission to overwrite; a fake that ignored this hid
      // a real defect in the restore path.
      const actual = diskBody === BASELINE ? 'digest_base' : 'digest_agent';
      if (expected === null ? diskBody !== '' : expected !== actual) {
        throw new Error('The plan changed on disk. Review the differences before saving.');
      }
      diskBody = body;
      return { digest: body === BASELINE ? 'digest_base' : 'digest_written' };
    },
  },
} as Parameters<typeof mock.module>[1]);

mock.module('../ui/platform/tauri/harness/plans.js', {
  exports: {
    createPlanHarnessSession: async () => {
      events.push('session:create');
      if (sessionFails) throw new Error('no agent is available');
      // A real creation is an await, and the surface is already locked during
      // it. Tests that care about that window hold it open here.
      if (sessionGate) await sessionGate.promise;
      return { binding: { sessionId: 'session_1' } };
    },
    closePlanHarnessSession: async () => {
      if (closeFails) {
        events.push('session:close-failed');
        throw new Error('the host is gone');
      }
      events.push('session:close');
    },
    sendPlanHarnessText: async () => {
      events.push('prompt:sent');
    },
  },
} as Parameters<typeof mock.module>[1]);

mock.module('../ui/platform/tauri/harness/events.js', {
  exports: {
    // A turn that never settles on its own, so each test controls when it ends
    // by emitting into the captured listener.
    onHarnessEvent: async (listener: (envelope: unknown) => void) => {
      harnessListener = listener;
      return () => {
        harnessListener = null;
        events.push('listener:off');
      };
    },
  },
} as Parameters<typeof mock.module>[1]);

const { usePlanBrainstorm } = await import('../ui/features/goals/editor/hooks/usePlanBrainstorm.js');
const { createDraftWriter } = await import('../ui/features/goals/editor/hooks/plan-draft-writer.js');
const planDisk = await import('../ui/features/goals/api/disk.js');

type Brainstorm = ReturnType<typeof usePlanBrainstorm>;

const DETAIL = {
  plan: { id: 'plan_1', slug: 'ledger', title: 'Ledger' },
} as unknown as Parameters<typeof usePlanBrainstorm>[0]['detail'];
const BINDING = { planId: 'plan_1', repositoryId: 'repo_1', worktreePath: '/tmp/wt', threadId: null } as unknown as Parameters<
  typeof usePlanBrainstorm
>[0]['binding'];

/** A document backed by the same fake disk, so a restore is observable. */
function makeDocument(): Parameters<typeof usePlanBrainstorm>[0]['document'] {
  const digestRef = { current: 'digest_base' as string | null };
  const writer = createDraftWriter({
    write: async (body, expected) => {
      const result = await planDisk.execWritePlan('plan-ledger', body, expected);
      digestRef.current = result.digest;
      return result.digest;
    },
    onState: () => undefined,
    onBody: () => undefined,
  });
  writer.seed(BASELINE, 'digest_base');
  return {
    draft: BASELINE,
    phase: 'ready',
    loadError: null,
    retryLoad: () => undefined,
    setDraft: () => undefined,
    state: { kind: 'clean' },
    contentDrift: false,
    flush: writer.flush,
    requestLeave: writer.requestLeave,
    replace: writer.replace,
    adopt: () => undefined,
    markConfirmed: () => undefined,
    digestRef,
  };
}

async function mountBrainstorm(
  t: TestContext,
): Promise<{ current: () => Brainstorm; unmount: () => Promise<void> }> {
  const root = createRoot(browser.document.createElement('div') as unknown as HTMLElement);
  const latest: { value: Brainstorm | null } = { value: null };
  const document = makeDocument();

  function Harness(): React.ReactNode {
    latest.value = usePlanBrainstorm({
      detail: DETAIL,
      binding: BINDING,
      document,
      harnessId: 'codex',
      modelId: 'gpt-5',
    });
    return null;
  }

  await act(async () => {
    root.render(createElement(Harness));
  });

  observeLocked = () => latest.value?.isWorking ?? false;
  let live = true;
  const unmount = async (): Promise<void> => {
    if (!live) return;
    live = false;
    observeLocked = null;
    await act(async () => root.unmount());
  };
  // Registered before any assertion runs, so a failure still tears the surface
  // down instead of leaving a live turn behind.
  t.after(unmount);

  return {
    current: () => {
      assert.ok(latest.value);
      return latest.value;
    },
    unmount,
  };
}

test.beforeEach(() => {
  events = [];
  diskBody = BASELINE;
  closeFails = false;
  sessionFails = false;
  sessionGate = null;
  harnessListener = null;
});

test('a completed turn applies returned Markdown through the document writer', async (t) => {
  const brainstorm = await mountBrainstorm(t);
  const result: { value: Awaited<ReturnType<Brainstorm['run']>> } = { value: null };
  await act(async () => {
    const running = brainstorm.current().run('pressure test', null, () => undefined);
    await waitForEvent('prompt:sent');
    emitTurnCompleted();
    result.value = await running;
  });

  assert.equal(diskBody, AGENT_OUTPUT.trim());
  assert.deepEqual(result.value, { activity: 'added "Rollout risks"', proposal: null });
  assert.equal(events.filter((entry) => entry.startsWith('write:agent')).length, 1);
});

test('a rewrite is proposed without mutating the draft', async (t) => {
  const brainstorm = await mountBrainstorm(t);
  const rewrite = '# Rewritten\n\nDifferent plan.\n';
  const result: { value: Awaited<ReturnType<Brainstorm['run']>> } = { value: null };
  await act(async () => {
    const running = brainstorm.current().run('rework it', null, () => undefined);
    await waitForEvent('prompt:sent');
    emitTurnCompleted(rewrite);
    result.value = await running;
  });

  assert.equal(diskBody, BASELINE);
  assert.deepEqual(result.value?.proposal, { body: rewrite.trim(), baseDigest: 'digest_base' });
  assert.ok(!events.some((entry) => entry.startsWith('write:')));
});

test('a turn that ends on its own but will not close is not a completed turn', async (t) => {
  // The turn finished normally, so every signal says "done" - except the one
  // that matters. The session would not close, so the agent may still be
  // writing, and classifying or restoring the file behind it would be a
  // decision made against a document another process still owns.
  const brainstorm = await mountBrainstorm(t);
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = brainstorm.current().run('pressure test', null, () => undefined);
    await Promise.resolve();
  });

  closeFails = true;
  await act(async () => {
    emitTurnCompleted();
    await running;
    await settle();
  });

  const recovery = brainstorm.current().recovery;
  assert.equal(recovery?.kind, 'stop-failed', 'a turn that would not close is not a clean end');
  assert.equal(brainstorm.current().isWorking, true, 'and the plan stays locked');
  assert.equal(recovery?.onKeepAgentText, null, 'nothing may be adopted from a live agent');
  assert.ok(
    !events.some((entry) => entry.startsWith('write:')),
    'and nothing may be written behind it either',
  );
  assert.ok(!events.includes('adopt:digest_agent'), 'nor adopted into the editor');
});

test('an uncontrolled turn becomes idle when a retry closes it', async (t) => {
  const brainstorm = await mountBrainstorm(t);
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = brainstorm.current().run('pressure test', null, () => undefined);
    await Promise.resolve();
  });
  closeFails = true;
  await act(async () => {
    emitTurnCompleted();
    await running;
    await settle();
  });
  assert.equal(brainstorm.current().recovery?.kind, 'stop-failed');

  closeFails = false;
  await act(async () => {
    brainstorm.current().recovery?.onRetry();
    await settle();
  });

  assert.equal(diskBody, BASELINE, 'the draft was never exposed to the agent');
  assert.equal(brainstorm.current().recovery, null, 'and the surface leaves recovery');
  assert.equal(brainstorm.current().isWorking, false, 'and unlocks');
});

test('stop during session creation closes the session it never admitted', async (t) => {
  // Between asking for a session and being handed one there is no handle to
  // stop, but there is very much an agent. Stop must still mean stop.
  const brainstorm = await mountBrainstorm(t);
  const openGate = holdSessionCreation();
  let admitted = false;
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = brainstorm.current().run('pressure test', null, () => {
      admitted = true;
    });
    await settle();
  });
  assert.ok(events.includes('session:create'), 'the session is being created');

  await act(async () => {
    await brainstorm.current().stop();
  });
  await act(async () => {
    openGate();
    await settleTurn(running);
  });

  assert.equal(admitted, false, 'a session nobody owns any more is never admitted');
  assert.ok(events.includes('session:close'), 'it is closed instead of left running');
  assert.ok(
    events.indexOf('session:close') > events.indexOf('session:create'),
    'the close happens to the session that was actually created',
  );
  assert.equal(brainstorm.current().isWorking, false, 'the surface unlocks rather than hanging');
  assert.equal(brainstorm.current().recovery, null);
});

test('unmounting during session creation does not strand the session', async (t) => {
  const brainstorm = await mountBrainstorm(t);
  const openGate = holdSessionCreation();
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = brainstorm.current().run('pressure test', null, () => undefined);
    await settle();
  });

  await brainstorm.unmount();
  await act(async () => {
    openGate();
    await settleTurn(running);
  });

  assert.ok(events.includes('session:close'), 'a session created after unmount still gets closed');
  assert.ok(events.includes('listener:off'), 'and nothing is left listening for a dead surface');
});

test('stop closes the session without writing the plan', async (t) => {
  const brainstorm = await mountBrainstorm(t);

  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = brainstorm.current().run('pressure test the rollout', null, () => undefined);
    await Promise.resolve();
  });

  await act(async () => {
    await brainstorm.current().stop();
    await running;
    await new Promise((resolve) => browser.setTimeout(resolve, 0));
  });

  assert.equal(diskBody, BASELINE, 'the plan is exactly as it was before the turn');
  assert.ok(!events.some((entry) => entry.startsWith('write:')));
  assert.equal(
    brainstorm.current().notice,
    'Stopped. The plan is unchanged.',
    'and the surface says so plainly',
  );
});

test('stop applies nothing and proposes nothing', async (t) => {
  const brainstorm = await mountBrainstorm(t);
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = brainstorm.current().run('pressure test', null, () => undefined);
    await Promise.resolve();
  });
  let result: unknown = 'unset';
  await act(async () => {
    await brainstorm.current().stop();
    result = await running;
  });

  assert.equal(result, null, 'a stopped turn yields no append, no proposal, no activity line');
  assert.ok(!events.includes('adopt:digest_agent'), 'nothing the agent wrote was adopted');
});

test('stop leaves the plan alone when the agent had not written yet', async (t) => {
  const brainstorm = await mountBrainstorm(t);
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = brainstorm.current().run('pressure test', null, () => undefined);
    await Promise.resolve();
  });

  await act(async () => {
    await brainstorm.current().stop();
    await running;
    await new Promise((resolve) => browser.setTimeout(resolve, 0));
  });

  assert.equal(diskBody, BASELINE);
  assert.ok(
    !events.some((entry) => entry.startsWith('write:')),
    'an untouched file needs no restore write',
  );
});

test('a session that cannot be closed is not a stop', async (t) => {
  const brainstorm = await mountBrainstorm(t);
  await act(async () => {
    void brainstorm.current().run('pressure test', null, () => undefined);
    await Promise.resolve();
  });
  closeFails = true;

  await act(async () => {
    await brainstorm.current().stop();
  });

  const recovery = brainstorm.current().recovery;
  assert.equal(recovery?.kind, 'stop-failed', 'the person is told the agent is still running');
  assert.equal(brainstorm.current().isWorking, true, 'and the plan stays locked');
  assert.equal(
    recovery?.onKeepAgentText,
    null,
    'adopting a file an unstopped agent may still be writing is not an option',
  );
  assert.ok(
    !events.some((entry) => entry.startsWith('write:')),
    'restoring behind an agent we could not stop would race its next write',
  );
});

test('a failed turn leaves the plan unchanged', async (t) => {
  const brainstorm = await mountBrainstorm(t);
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = brainstorm.current().run('pressure test', null, () => undefined);
    await Promise.resolve();
  });

  await act(async () => {
    emitTurnError();
    await running;
    await new Promise((resolve) => browser.setTimeout(resolve, 0));
  });

  assert.equal(diskBody, BASELINE, 'an abnormal end leaves the baseline bytes');
  assert.ok(!events.some((entry) => entry.startsWith('write:')));
  assert.equal(brainstorm.current().isWorking, false);
});

test('the prompt is kept until the turn is actually admitted', async (t) => {
  const brainstorm = await mountBrainstorm(t);
  sessionFails = true;
  let admitted = false;

  await act(async () => {
    await brainstorm.current().run('pressure test', null, () => {
      admitted = true;
    });
  });

  assert.equal(admitted, false, 'a turn that never started must not clear the composer');
  assert.equal(brainstorm.current().isWorking, false);
});

test('leaving stops a live turn without changing the plan', async (t) => {
  const brainstorm = await mountBrainstorm(t);
  await act(async () => {
    void brainstorm.current().run('pressure test', null, () => undefined);
    await Promise.resolve();
  });
  let mayLeave: string = '';
  await act(async () => {
    mayLeave = await brainstorm.current().requestLeave();
  });

  assert.equal(mayLeave, 'allow', 'leaving is allowed once the turn is settled');
  assert.equal(diskBody, BASELINE, 'and no returned output was applied');
  assert.ok(events.includes('session:close'), 'the agent is stopped, not abandoned');
});

test('leaving is refused while the plan is unrecovered', async (t) => {
  const brainstorm = await mountBrainstorm(t);
  await act(async () => {
    void brainstorm.current().run('pressure test', null, () => undefined);
    await Promise.resolve();
  });
  closeFails = true;

  let mayLeave: string = '';
  await act(async () => {
    mayLeave = await brainstorm.current().requestLeave();
  });

  // Not merely "no": the shell has to know that discarding would settle nothing
  // here, so it must not offer to leave the plan behind.
  assert.equal(
    mayLeave,
    'termination_unknown',
    'an agent that will not stop must not be walked away from',
  );
});

test('unmounting with a live turn does not strand the session', async (t) => {
  const brainstorm = await mountBrainstorm(t);
  await act(async () => {
    void brainstorm.current().run('pressure test', null, () => undefined);
    await Promise.resolve();
  });

  await brainstorm.unmount();

  assert.ok(events.includes('session:close'), 'the session is closed even without a leave gate');
  assert.ok(events.includes('listener:off'), 'and nothing is left listening for a dead surface');
});
