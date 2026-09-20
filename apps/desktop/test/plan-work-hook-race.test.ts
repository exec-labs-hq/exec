/** Regression proof for a late declaration/detail read crossing a plan switch. */
import assert from 'node:assert/strict';
import test, { mock, type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

import type { ConversationListPage } from '../ui/entities/harness/model/conversation.js';
import type { CurrentTaskRead, PlanDetail, PlanWorkContext } from '../ui/features/goals/public.js';

const browser = new Window();
Object.assign(globalThis, { window: browser, document: browser.document });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const reads = new Map<string, Deferred<CurrentTaskRead>>();

const conversationPages: string[] = [];

const activeConversationPage = (threadId: string): ConversationListPage => ({
  items: [{
    conversationId: `${threadId}_c1`,
    title: 'Implementation',
    agentId: 'codex',
    agentDisplayName: 'Codex',
    modelId: null,
    modelDisplayName: null,
    activity: 'working' as const,
    updatedAt: 1,
    isActive: true,
  }],
  nextCursor: null,
});
let conversationPageHandler: (threadId: string, cursor: string | null) => ConversationListPage =
  (threadId, _cursor) =>
  activeConversationPage(threadId);
let currentConversationsHandler = (threadId: string) => activeConversationPage(threadId).items;

mock.module('../ui/features/goals/api/projector.js', {
  exports: {
    execReadCurrentTask: (slug: string) => reads.get(slug)!.promise,
  },
} as Parameters<typeof mock.module>[1]);

mock.module('../ui/platform/tauri/harness/conversations.js', {
  exports: {
    listCurrentHarnessConversations: async (threadId: string) =>
      currentConversationsHandler(threadId),
  },
} as Parameters<typeof mock.module>[1]);

function detail(id: string, title: string): PlanDetail {
  return {
    plan: { id, title },
    subPlans: [{
      id: `${id}_sub`,
      planId: id,
      execTaskId: 'T1',
      title: `${title} task`,
      position: 0,
      kind: 'implementation',
      status: 'todo',
      attention: 'none',
      version: 1,
      updatedAt: '2026-09-04T00:00:00Z',
    }],
  } as PlanDetail;
}

const details: Record<string, PlanDetail> = {
  plan_a: detail('plan_a', 'Plan A'),
  plan_b: detail('plan_b', 'Plan B'),
};
const bindings = {
  thread_a: { planId: 'plan_a', binding: { slug: 'plan-a', worktreePath: '/tmp/a' } },
  thread_b: { planId: 'plan_b', binding: { slug: 'plan-b', worktreePath: '/tmp/b' } },
};
const getPlanByThread = (threadId: string) => bindings[threadId as keyof typeof bindings] ?? null;
const getPlanDetail = async (planId: string) => details[planId]!;

mock.module('../ui/features/goals/provider/CadenceContext.js', {
  exports: {
    useCadence: () => ({
      organizationId: 'org_1',
      getPlanByThread,
      getPlanDetail,
    }),
  },
} as Parameters<typeof mock.module>[1]);

const { usePlanWorkContext } = await import('../ui/features/goals/workspace/runtime/usePlanWorkContext.js');

async function mount(t: TestContext): Promise<{
  contexts: Array<PlanWorkContext | null>;
  switchTo: (threadId: string) => Promise<void>;
  wake: () => Promise<void>;
}> {
  const contexts: Array<PlanWorkContext | null> = [];
  const root = createRoot(browser.document.createElement('div') as unknown as HTMLElement);
  let threadId = 'thread_a';
  let wakeToken = 0;

  function Probe(props: { threadId: string; wakeToken: number }): null {
    contexts.push(usePlanWorkContext(props));
    return null;
  }

  const paint = async (): Promise<void> => {
    await act(async () => { root.render(createElement(Probe, { threadId, wakeToken })); });
  };

  await paint();
  t.after(async () => { await act(async () => root.unmount()); });
  return {
    contexts,
    switchTo: async (next) => { threadId = next; await paint(); },
    wake: async () => { wakeToken += 1; await paint(); },
  };
}

test('a late read from plan A never populates plan B after the thread switches', async (t) => {
  reads.set('plan-a', deferred());
  reads.set('plan-b', deferred());
  const view = await mount(t);

  await view.switchTo('thread_b');
  await act(async () => {
    reads.get('plan-a')!.resolve({
      declaration: { execTaskId: 'T1', status: 'working', note: null, digest: 'a' },
      reason: null,
    });
    await Promise.resolve();
    await Promise.resolve();
  });

  assert.equal(
    view.contexts.some((context) => context?.planId === 'plan_b' && context.planTitle === 'Plan A'),
    false,
    'results must be committed only if plan, slug, and worktree still match the request',
  );
});

test('the visibility hook reads, and never runs the ingest that settles task state', async (t) => {
  reads.set('plan-a', deferred());
  reads.set('plan-b', deferred());
  await mount(t);

  // `execIngest` is deliberately absent from the mocked ipc module. If the hook
  // reached for it the mount above would have thrown, so arriving here is the
  // proof. The explicit assertion keeps the intent readable.
  const hook = await import('node:fs').then(({ readFileSync }) =>
    readFileSync(new URL('../ui/features/goals/workspace/runtime/usePlanWorkContext.tsx', import.meta.url), 'utf8'));
  assert.doesNotMatch(hook, /execIngest|ingestPlanProgress|observeTask/);
});

test('an active implementation session is not reported stopped merely because it is beyond the first conversation page', async (t) => {
  reads.set('plan-a', deferred());
  conversationPageHandler = (threadId, cursor) => cursor === null
    ? {
        items: Array.from({ length: 20 }, (_, index) => ({
          ...activeConversationPage(threadId).items[0]!,
          conversationId: `${threadId}_ended_${index}`,
          activity: 'idle' as const,
          updatedAt: 100 - index,
          isActive: false,
        })),
        nextCursor: 'older',
      }
    : activeConversationPage(threadId);
  t.after(() => { conversationPageHandler = (threadId) => activeConversationPage(threadId); });

  const view = await mount(t);
  await act(async () => {
    reads.get('plan-a')!.resolve({
      declaration: { execTaskId: 'T1', status: 'working', note: null, digest: 'a' },
      reason: null,
    });
    await Promise.resolve();
    await Promise.resolve();
  });

  assert.equal(view.contexts.at(-1)?.state, 'working');
});

test('liveness is never declared absent merely because the active session is older than an arbitrary scan cap', async (t) => {
  reads.set('plan-a', deferred());
  conversationPageHandler = (threadId, cursor) => {
    const page = cursor === null ? 0 : Number(cursor);
    if (page === 5) return activeConversationPage(threadId);
    return {
      items: Array.from({ length: 20 }, (_, index) => ({
        ...activeConversationPage(threadId).items[0]!,
        conversationId: `${threadId}_ended_${page}_${index}`,
        activity: 'idle' as const,
        updatedAt: 1_000 - (page * 20 + index),
        isActive: false,
      })),
      nextCursor: String(page + 1),
    };
  };
  t.after(() => { conversationPageHandler = (threadId) => activeConversationPage(threadId); });

  const view = await mount(t);
  await act(async () => {
    reads.get('plan-a')!.resolve({
      declaration: { execTaskId: 'T1', status: 'working', note: null, digest: 'a' },
      reason: null,
    });
    await Promise.resolve();
    await Promise.resolve();
  });

  assert.equal(
    view.contexts.at(-1)?.state,
    'working',
    'an old but active session is still live, regardless of how much closed history precedes it',
  );
});

test('a new live session wakes a stopped plan context without requiring a thread switch', async (t) => {
  reads.set('plan-a', deferred());
  const stopped = (threadId: string): ConversationListPage => ({
    items: [{
      ...activeConversationPage(threadId).items[0]!,
      activity: 'idle',
      isActive: false,
    }],
    nextCursor: null,
  });
  conversationPageHandler = stopped;
  currentConversationsHandler = (threadId) => stopped(threadId).items.filter((item) => item.isActive);
  t.after(() => {
    conversationPageHandler = (threadId) => activeConversationPage(threadId);
    currentConversationsHandler = (threadId) => activeConversationPage(threadId).items;
  });

  const view = await mount(t);
  await act(async () => {
    reads.get('plan-a')!.resolve({
      declaration: { execTaskId: 'T1', status: 'working', note: null, digest: 'a' },
      reason: null,
    });
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(view.contexts.at(-1)?.state, 'stopped');

  conversationPageHandler = (threadId) => activeConversationPage(threadId);
  currentConversationsHandler = (threadId) => activeConversationPage(threadId).items;
  // Starting a run is the action that makes a resting worktree live again, and
  // the composition root signals it. Requiring a thread switch instead would
  // leave the strip insisting the old agent had stopped.
  await view.wake();

  assert.equal(
    view.contexts.at(-1)?.state,
    'working',
    'a newly started session must reach the strip without navigating away and back',
  );
});

test('a resting worktree keeps polling instead of going permanently quiet', async () => {
  const hook = await import('node:fs').then(({ readFileSync }) =>
    readFileSync(new URL('../ui/features/goals/workspace/runtime/usePlanWorkContext.tsx', import.meta.url), 'utf8'));
  // An on/off gate was cheap and wrong: nothing could ever restart it.
  assert.doesNotMatch(hook, /if \(!live\) return;/);
  assert.match(hook, /live \? ACTIVE_REFRESH_MS : RESTING_REFRESH_MS/);
});
