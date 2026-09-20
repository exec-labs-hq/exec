/** Runtime tests for Run's page-level state machine and keyboard decisions. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

const browser = new Window();
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const { usePlanRun } = await import('../ui/features/goals/editor/hooks/usePlanRun.js');
const { canConfirmPlan } = await import('../ui/features/goals/editor/components/PlanHeader.js');

type PlanRun = ReturnType<typeof usePlanRun>;
type PlanRunProps = Parameters<typeof usePlanRun>[0];

const plan = {
  id: 'plan_1',
  title: 'Improve plan Run',
  confirmedPlanRevisionId: 'rev_1',
} as PlanRunProps['plan'] & {};

async function mount(t: TestContext, overrides: Partial<PlanRunProps> = {}): Promise<{
  current: () => PlanRun;
}> {
  const host = browser.document.createElement('div');
  browser.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const latest: { value: PlanRun | null } = { value: null };
  const props: PlanRunProps = {
    plan,
    isOwner: true,
    isPlanBusy: false,
    hasOpenComments: false,
    harnessId: 'codex',
    modelId: 'gpt-5.6',
    onConfigureAgent: () => undefined,
    onOpenCommentsBlocked: () => undefined,
    canPrepareImplementation: true,
    onPrepareImplementation: async () => ({ planRevisionId: 'rev_1', body: '# Confirmed\n' }),
    onBeforeImplementation: async () => true,
    onStartImplementation: async () => undefined,
    ...overrides,
  };
  function Harness(): null {
    latest.value = usePlanRun(props);
    return null;
  }
  await act(async () => {
    root.render(createElement(Harness));
  });
  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  return {
    current: () => {
      assert.ok(latest.value);
      return latest.value;
    },
  };
}

test('Run closes quietly when a worktree progress operation is cancelled', async (t) => {
  const cancelled = new Error('cancelled by user');
  cancelled.name = 'cancelled';
  const run = await mount(t, {
    onStartImplementation: async () => {
      throw cancelled;
    },
  });

  await act(async () => {
    run.current().show();
  });
  assert.equal(run.current().open, true);
  await act(async () => {
    run.current().submit();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(run.current().open, false);
  assert.equal(run.current().error, null);
});

test('Run settles the mounted plan surface before it starts implementation', async (t) => {
  let starts = 0;
  const run = await mount(t, {
    onBeforeImplementation: async () => false,
    onStartImplementation: async () => {
      starts += 1;
    },
  });

  await act(async () => {
    run.current().show();
    run.current().submit();
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(starts, 0);
  assert.equal(run.current().open, true);
  assert.equal(
    run.current().error,
    "Couldn't start implementation for this plan. Try again when the plan is ready.",
  );
});

test('implementation failure reopens Run with actionable recovery instead of disappearing', async (t) => {
  const run = await mount(t, {
    onStartImplementation: async () => {
      throw new Error('the worktree could not be created');
    },
  });

  await act(async () => {
    run.current().show();
    run.current().submit();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(run.current().open, true);
  assert.equal(
    run.current().error,
    "Couldn't start implementation for this plan. Try again when the plan is ready.",
  );
});

test('Run reports distinct owner and busy-action refusals', async (t) => {
  const owner = await mount(t, { isOwner: false });
  assert.equal(owner.current().runUnavailableReason, 'Only the plan owner can run this plan.');

  const busy = await mount(t, { isPlanBusy: true });
  assert.equal(busy.current().runUnavailableReason, 'A plan action is already in progress.');
});

test('Run refuses while human comments remain open', async (t) => {
  let implementationStarts = 0;
  let refusals = 0;
  const run = await mount(t, {
    hasOpenComments: true,
    onOpenCommentsBlocked: () => {
      refusals += 1;
    },
    onStartImplementation: async () => {
      implementationStarts += 1;
    },
  });

  await act(async () => {
    run.current().show();
    run.current().submit();
    await Promise.resolve();
  });

  assert.equal(run.current().open, false);
  assert.equal(implementationStarts, 0);
  assert.equal(refusals, 2);
});

test('Confirm is unavailable while Run pins the exact implementation revision', () => {
  assert.equal(canConfirmPlan(true, true, false, false), true);
  assert.equal(canConfirmPlan(true, true, false, true), false);
  assert.equal(canConfirmPlan(true, true, true, false), false);
});

test('Run never carries an AI review branch through its state machine', () => {
  const source = readFileSync(
    new URL('../ui/features/goals/editor/hooks/usePlanRun.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(source, /onReview\b|PlanRunAction|runAIReview/);
});
