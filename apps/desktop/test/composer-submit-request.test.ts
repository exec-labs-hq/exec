/**
 * Sending a review fix without typing it.
 *
 * "Fix with AI" attaches the finding and asks the agent to fix it. Three things
 * have to hold for that to be safe: the ask takes the same send path a typed
 * message takes, one request produces exactly one turn, and a composer that
 * cannot send - no agent chosen yet - leaves the ask in the draft rather than
 * dropping it or choosing an agent on the person's behalf.
 */
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const browser = new Window();
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  HTMLElement: browser.HTMLElement,
  Node: browser.Node,
  MutationObserver: browser.MutationObserver,
  ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  DOMRect: browser.DOMRect,
  requestAnimationFrame: (callback: (time: number) => void) => browser.setTimeout(() => callback(0), 0),
  cancelAnimationFrame: (handle: unknown) => browser.clearTimeout(handle as never),
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const READY_AGENT = {
  harnessId: 'codex',
  displayName: 'Codex',
  readiness: 'ready',
  enabled: true,
  capabilities: { commandDiscovery: 'none', executableCommands: false },
  models: [{ id: 'gpt-5', displayName: 'GPT-5' }],
};

let inventory: unknown[] = [READY_AGENT];

const catalogApi = await import('../ui/platform/tauri/harness/catalog.js');
mock.module('../ui/platform/tauri/harness/catalog.js', {
  exports: {
    ...catalogApi,
    getHarnessInventory: async () => ({ op: 'inventory.refresh', items: inventory }),
  },
} as Parameters<typeof mock.module>[1]);

const conversationApi = await import('../ui/platform/tauri/harness/conversations.js');
mock.module('../ui/platform/tauri/harness/conversations.js', {
  exports: {
    ...conversationApi,
    listHarnessConversationPage: async () => ({ items: [], nextCursor: null }),
  },
} as Parameters<typeof mock.module>[1]);

const { HarnessComposer } = await import('../ui/features/conversations/composer/components/HarnessComposer.js');
const { resetReadyHarnesses } = await import('../ui/features/agents/public.js');
/** The ask a surface sends along with what it attached. */
const FIX_REVIEW_FINDING_PROMPT = 'Fix the attached review finding.';

const FINDING = {
  id: 'review:c1',
  label: 'session.ts:12',
  detail: 'Unbounded retry - session.ts:12',
  text: 'AI review finding (High severity)\nFinding: Unbounded retry',
};

interface Sent {
  text: string;
}

/**
 * One mounted composer, with its agent inventory already settled.
 *
 * Mounting and settling are one step because the inventory resolves in a
 * microtask after the first render: separating them lands that state update
 * outside `act`.
 */
async function mount(
  props: Record<string, unknown>,
): Promise<{
  root: Root;
  container: HTMLElement;
  sent: Sent[];
  handled: number[];
  render: (next: Record<string, unknown>) => Promise<void>;
}> {
  const container = browser.document.createElement('div') as unknown as HTMLElement;
  browser.document.body.appendChild(container as never);
  const sent: Sent[] = [];
  const handled: number[] = [];
  const base = {
    layout: 'docked',
    activeHarnessId: 'codex',
    activeModelId: 'gpt-5',
    activeConversationId: 'conv_1',
    isWorking: false,
    isUnavailable: false,
    onLoadModels: async () => READY_AGENT.models,
    onEnsureSession: async () => ({
      binding: { sessionId: 'conv_1' },
      commands: [],
      models: READY_AGENT.models,
    }),
    onSubmitText: async (text: string) => { sent.push({ text }); },
    onSubmitRequestHandled: (id: number) => { handled.push(id); },
    onInvokeCommand: async () => undefined,
    onInterrupt: async () => undefined,
    onOpenAgentSettings: () => undefined,
    contextItems: [FINDING],
  };
  // The agent list is shared process-wide, so each mount starts from nothing
  // rather than inheriting the previous test's answer.
  resetReadyHarnesses();
  const root = createRoot(container);
  const render = async (next: Record<string, unknown>): Promise<void> => {
    await act(async () => {
      root.render(createElement(HarnessComposer as never, { ...base, ...props, ...next }));
      await new Promise((resolve) => browser.setTimeout(resolve, 0));
    });
  };
  await render({});
  return { root, container, sent, handled, render };
}

test('a submit request sends the attached finding and its ask down the typed path, once', async () => {
  inventory = [READY_AGENT];
  const view = await mount({});

  await view.render({ submitRequest: { id: 1, text: FIX_REVIEW_FINDING_PROMPT } });

  assert.equal(view.sent.length, 1, 'one request is one turn');
  assert.match(view.sent[0]!.text, /AI review finding \(High severity\)/, 'the finding travels');
  assert.match(view.sent[0]!.text, new RegExp(FIX_REVIEW_FINDING_PROMPT), 'the ask travels with it');

  // A re-render carrying the same request must not send it again.
  await view.render({ submitRequest: { id: 1, text: FIX_REVIEW_FINDING_PROMPT } });
  assert.equal(view.sent.length, 1, 'a re-render cannot repeat a turn');
  // The caller is told, so the request is dropped and cannot be answered again
  // by the next composer to mount.
  assert.deepEqual(view.handled, [1]);

  act(() => { view.root.unmount(); });
});

test('a conversation whose agent is unavailable never gets a substitute', async () => {
  // `base` opens conversation conv_1. Its agent is gone, and a saved
  // conversation is bound to the agent it was created with, so the ask waits
  // in the draft rather than being sent to some other agent.
  inventory = [];
  const view = await mount({ activeHarnessId: null, activeModelId: null });

  await view.render({ submitRequest: { id: 1, text: FIX_REVIEW_FINDING_PROMPT } });

  assert.equal(view.sent.length, 0, 'a bound conversation never changes agent');
  const textarea = view.container.querySelector('textarea');
  assert.equal(textarea?.value, FIX_REVIEW_FINDING_PROMPT, 'the ask is left where it can be sent');
  assert.deepEqual(view.handled, [1], 'an unsendable request is still answered');

  act(() => { view.root.unmount(); });
});

test('an unbound draft sends with the one configured agent, unprompted', async () => {
  // The whole point of the default: someone who configured an agent should not
  // have to choose it again on every new chat.
  inventory = [READY_AGENT];
  const view = await mount({ activeHarnessId: null, activeModelId: null, activeConversationId: null });

  await view.render({
    activeHarnessId: null,
    activeModelId: null,
    activeConversationId: null,
    submitRequest: { id: 1, text: FIX_REVIEW_FINDING_PROMPT },
  });

  assert.equal(view.sent.length, 1, 'the configured agent is a choice already made');
  act(() => { view.root.unmount(); });
});
