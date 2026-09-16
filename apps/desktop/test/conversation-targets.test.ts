/**
 * Which worktrees get a "Send to" destination picker.
 *
 * The picker was gated on how many chat tabs happened to be open, so it came
 * and went: a worktree with a history of conversations showed no picker as soon
 * as only one of them was open, which is the state after every restart. The
 * destinations are durable, so the gate has to read them.
 */
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

const browser = new Window();
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  MutationObserver: browser.MutationObserver,
  ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pageCalls: Array<{ threadId: string; limit: number }> = [];
let savedConversations: unknown[] = [];
let failNextPage = false;

mock.module('../ui/platform/tauri/harness/conversations.js', {
  exports: {
    listHarnessConversationPage: async (threadId: string, _cursor: string | null, limit: number) => {
      pageCalls.push({ threadId, limit });
      if (failNextPage) throw new Error('store unavailable');
      return { items: savedConversations, nextCursor: null };
    },
  },
} as Parameters<typeof mock.module>[1]);

const { useMultipleConversationTargets, CONVERSATION_TARGET_PROBE_LIMIT } =
  await import('../ui/features/conversations/composer/workspace/useMultipleConversationTargets.js');

type Options = Parameters<typeof useMultipleConversationTargets>[0];

/** Render the hook and read its answer from the DOM, as a person would see it. */
async function answerFor(options: Options): Promise<{
  value: () => boolean;
  update: (next: Options) => Promise<void>;
  unmount: () => void;
}> {
  const container = browser.document.createElement('div');
  browser.document.body.appendChild(container as never);
  const root = createRoot(container as never);
  const Probe = (props: Options): React.JSX.Element =>
    createElement('span', null, useMultipleConversationTargets(props) ? 'yes' : 'no');
  const update = async (next: Options): Promise<void> => {
    await act(async () => {
      root.render(createElement(Probe, next));
      await new Promise((resolve) => browser.setTimeout(resolve, 0));
    });
  };
  await update(options);
  return {
    value: () => container.textContent === 'yes',
    update,
    unmount: () => act(() => { root.unmount(); }),
  };
}

const base: Options = {
  threadId: 'thread_1',
  refreshToken: 0,
  openChatTabs: 1,
  hasUnsentDraft: false,
};

test('two saved conversations show the picker even with a single tab open', async () => {
  savedConversations = [{ conversationId: 'c1' }, { conversationId: 'c2' }];
  const probe = await answerFor(base);

  assert.equal(probe.value(), true, 'the destinations exist whether or not their tabs do');
  assert.deepEqual(pageCalls.at(-1), { threadId: 'thread_1', limit: CONVERSATION_TARGET_PROBE_LIMIT });

  probe.unmount();
});

test('one saved conversation and an unsent draft are two destinations', async () => {
  savedConversations = [{ conversationId: 'c1' }];
  const withoutDraft = await answerFor(base);
  assert.equal(withoutDraft.value(), false, 'one place to send is not a choice');
  withoutDraft.unmount();

  const withDraft = await answerFor({ ...base, hasUnsentDraft: true });
  assert.equal(withDraft.value(), true, 'a draft is somewhere a message can land');
  withDraft.unmount();
});

test('two open drafts are two destinations no store row describes yet', async () => {
  savedConversations = [];
  const probe = await answerFor({ ...base, openChatTabs: 2 });
  assert.equal(probe.value(), true);
  probe.unmount();
});

test('switching worktrees never answers with the previous worktree count', async () => {
  savedConversations = [{ conversationId: 'c1' }, { conversationId: 'c2' }];
  const probe = await answerFor(base);
  assert.equal(probe.value(), true);

  // The next worktree has one conversation; its answer must replace, not
  // inherit, the busy worktree's.
  savedConversations = [{ conversationId: 'c3' }];
  await probe.update({ ...base, threadId: 'thread_2' });
  assert.equal(probe.value(), false);

  probe.unmount();
});

test('a failed lookup leaves the last answer standing rather than blinking the picker', async () => {
  savedConversations = [{ conversationId: 'c1' }, { conversationId: 'c2' }];
  const probe = await answerFor(base);
  assert.equal(probe.value(), true);

  failNextPage = true;
  await probe.update({ ...base, refreshToken: 1 });
  assert.equal(probe.value(), true, 'unknown is not zero');
  failNextPage = false;

  probe.unmount();
});
