/**
 * What a plan document is seeded from, and when it becomes writable.
 *
 * The original defect was quiet. A plan with no saved row was seeded from
 * the generated template as though it were already saved, so the draft was
 * clean with no digest behind it: the first flush wrote nothing and returned
 * nothing, and Confirm and Brainstorm - which both flush first - refused until
 * the person happened to type. And a worktree binding that arrived late left
 * This is not visible in a screenshot and can lose work, so it is pinned here.
 */
import assert from 'node:assert/strict';
import test, { mock, type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

const browser = new Window();
Object.assign(globalThis, { window: browser, document: browser.document });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CONFIRMED = '# Ledger\n\nThe confirmed revision.\n';
const LOCAL = '# Ledger\n\nThe local draft.\n';

/** What SQLite currently holds, or null when the plan has no saved row yet. */
let diskBody: string | null = null;
/** Every guarded write this surface issued, in order. */
let writes: Array<{ body: string; expected: string | null }> = [];
const digestOf = (body: string): string => `digest_${body.length}`;

// `exports` is the current option name; the installed @types/node still
// describes the deprecated `namedExports`, hence the cast.
mock.module('../ui/shared/ipc.js', {
  exports: {
    execReadPlan: async () => {
      return diskBody === null
        ? { body: null, digest: null }
        : { body: diskBody, digest: digestOf(diskBody) };
    },
    execWritePlan: async (_planId: string, body: string, expected: string | null) => {
      writes.push({ body, expected });
      // Mirror the native precondition: a null expected digest is create-only,
      // not permission to overwrite.
      const actual = diskBody === null ? null : digestOf(diskBody);
      if (expected !== actual) {
        throw new Error('The plan changed. Review the latest version before saving.');
      }
      diskBody = body;
      return { digest: digestOf(body) };
    },
    execPlanContentDrift: async () => ({ contentDrift: false }),
  },
} as Parameters<typeof mock.module>[1]);

const { usePlanDocument } = await import('../ui/console/cadence/plan/usePlanDocument.js');
const { planTemplate } = await import('../ui/console/cadence/plan-identity.js');

type Document = ReturnType<typeof usePlanDocument>;

const TEMPLATE = planTemplate('Ledger', '');
const DETAIL = {
  plan: { id: 'plan_1', slug: 'ledger', title: 'Ledger' },
  confirmedPlanBody: CONFIRMED,
} as unknown as Parameters<typeof usePlanDocument>[0]['detail'];
const NEW_DETAIL = {
  plan: { id: 'plan_1', slug: 'ledger', title: 'Ledger' },
} as unknown as Parameters<typeof usePlanDocument>[0]['detail'];
interface Mounted {
  current: () => Document;
}

async function mountDocument(
  t: TestContext,
  detail = DETAIL,
): Promise<Mounted> {
  const root = createRoot(browser.document.createElement('div') as unknown as HTMLElement);
  const latest: { value: Document | null } = { value: null };

  function Harness(): React.ReactNode {
    const value = usePlanDocument({ planId: 'plan_1', detail });
    latest.value = value;
    return null;
  }

  await act(async () => {
    root.render(createElement(Harness));
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  return {
    current: () => {
      assert.ok(latest.value);
      return latest.value;
    },
  };
}

test.beforeEach(() => {
  diskBody = null;
  writes = [];
});

test('a plan with no file yet is created before the draft is called ready', async (t) => {
  const document = await mountDocument(t, NEW_DETAIL);

  assert.deepEqual(
    writes,
    [{ body: TEMPLATE, expected: null }],
    'the template reaches disk through the create-only precondition',
  );
  assert.equal(diskBody, TEMPLATE, 'so the plan really does exist');
  assert.equal(document.current().phase, 'ready');
});

test('a freshly created plan can be confirmed without typing into it first', async (t) => {
  // Confirm and Brainstorm both flush before they do anything. A draft seeded
  // as already-saved with no digest made that flush a no-op that reported
  // failure, so both refused on a plan the person had only just created.
  const document = await mountDocument(t, NEW_DETAIL);

  let flushed: { body: string; digest: string } | null = null;
  await act(async () => {
    flushed = await document.current().flush();
  });

  assert.deepEqual(flushed, { body: TEMPLATE, digest: digestOf(TEMPLATE) }, 'the flush reports the exact durable snapshot');
  assert.equal(writes.length, 1, 'and it writes nothing more, because nothing changed');
});

test('a newly opened confirmed plan seeds its local row from the confirmed snapshot', async (t) => {
  const document = await mountDocument(t);

  assert.deepEqual(writes, [{ body: CONFIRMED, expected: null }]);
  assert.equal(diskBody, CONFIRMED);
  assert.equal(document.current().draft, CONFIRMED);
  assert.equal(document.current().phase, 'ready');
});

test('an existing draft is read rather than overwritten by the template', async (t) => {
  diskBody = LOCAL;
  const document = await mountDocument(t);

  assert.deepEqual(writes, [], 'a plan that exists is never rewritten just to be opened');
  assert.equal(document.current().draft, LOCAL);
  assert.equal(document.current().phase, 'ready');
});
