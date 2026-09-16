/** Runtime confirmation contracts: reuse a clean revision, publish exact disk bytes. */
import assert from 'node:assert/strict';
import test, { mock, type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

const browser = new Window();
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const publishes: unknown[][] = [];
mock.module('../ui/features/plans/api/projector.js', {
  exports: {
    execPublish: async (...args: unknown[]) => {
      publishes.push(args);
      return { planRevisionId: 'rev_new', indexed: true };
    },
    execReindex: async () => ({ planRevisionId: 'rev_new', indexed: true }),
  },
} as Parameters<typeof mock.module>[1]);

const { usePlanPublish } = await import('../ui/features/plans/editor/hooks/usePlanPublish.js');
type PlanPublish = ReturnType<typeof usePlanPublish>;
type PlanPublishProps = Parameters<typeof usePlanPublish>[0];

const detail = {
  plan: {
    id: 'plan_1',
    slug: 'reliable-run',
    confirmedPlanRevisionId: 'rev_existing',
  },
  confirmedPlanBody: '# Existing\n',
  subPlans: [],
} as unknown as PlanPublishProps['detail'];

const binding = {
  planId: 'plan_1',
  repositoryId: 'repo_1',
  threadId: null,
  worktreePath: '/tmp/plan-scope',
  scopeId: 'scope_1',
  slug: 'reliable-run',
} as unknown as PlanPublishProps['binding'];

function documentFor(
  draft: string,
  contentDrift: boolean,
  settled: { body: string; digest: string },
  marked: { value: number },
): PlanPublishProps['document'] {
  return {
    draft,
    contentDrift,
    phase: 'ready',
    flush: async () => settled,
    markConfirmed: () => {
      marked.value += 1;
    },
  } as PlanPublishProps['document'];
}

async function mount(
  t: TestContext,
  document: PlanPublishProps['document'],
): Promise<PlanPublish> {
  const host = browser.document.createElement('div');
  browser.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  const latest: { value: PlanPublish | null } = { value: null };
  function Harness(): null {
    latest.value = usePlanPublish({
      planId: 'plan_1',
      organizationId: 'org_1',
      detail,
      binding,
      document,
      status: {
        setPublish: () => undefined,
        reportError: () => undefined,
      } as unknown as PlanPublishProps['status'],
      reload: async () => undefined,
      refreshPlans: async () => undefined,
    });
    return null;
  }
  await act(async () => {
    root.render(createElement(Harness));
  });
  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  assert.ok(latest.value);
  return latest.value;
}

test.beforeEach(() => {
  publishes.length = 0;
});

test('Run reuses the current confirmed snapshot when the editable bytes have not changed', async (t) => {
  const marked = { value: 0 };
  const publish = await mount(t, documentFor('# Existing\n', false, {
    body: '# Existing\n', digest: 'digest_existing',
  }, marked));

  let prepared: Awaited<ReturnType<typeof publish.prepareImplementation>> = null;
  await act(async () => {
    prepared = await publish.prepareImplementation();
  });
  assert.deepEqual(prepared, { planRevisionId: 'rev_existing', body: '# Existing\n' });
  assert.equal(publishes.length, 0, 'an unchanged Run must not mint another immutable revision');
  assert.equal(marked.value, 0);
});

test('confirmation publishes the exact body returned by flush, never a later React draft', async (t) => {
  const marked = { value: 0 };
  const settled = { body: '# Durable bytes\n', digest: 'digest_durable' };
  const publish = await mount(t, documentFor('# Later React state\n', true, settled, marked));

  let prepared: Awaited<ReturnType<typeof publish.prepareImplementation>> = null;
  await act(async () => {
    prepared = await publish.prepareImplementation();
  });
  assert.deepEqual(prepared, { planRevisionId: 'rev_new', body: settled.body });
  assert.equal(publishes.length, 1);
  const [organizationId, planId, repositoryId, digest, documents] = publishes[0]!;
  assert.equal(organizationId, 'org_1');
  assert.equal(planId, 'plan_1');
  assert.equal(repositoryId, 'repo_1');
  assert.equal(digest, settled.digest);
  assert.equal((documents as Array<{ body: string }>)[0]?.body, settled.body);
  assert.equal(marked.value, 1);
});
