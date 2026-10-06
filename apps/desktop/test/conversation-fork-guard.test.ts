/**
 * A follow-up must continue the conversation it was typed into.
 *
 * The incident this pins, reconstructed from a real session: a person sent
 * "Hi" to OpenCode, changed the model in the prompt box, asked a follow-up, and
 * the follow-up landed in a brand-new conversation. Harness Host recorded two
 * `session.create` operations and no resume, so the fork was decided in the
 * renderer. Two of the three ways it happened needed no intent at all:
 *
 *  1. Clicking the model row the menu already marks "Selected". A conversation
 *     that stored no model shows the agent's catalog default there, so acting
 *     on it sent a concrete model the binding did not hold.
 *  2. Clicking the agent already selected, which reset the model to that
 *     agent's catalog default.
 *  3. Deliberately choosing another model, which is a legitimate thing to want
 *     but silently replaced the transcript with an empty chat.
 *
 * A conversation is frozen to its agent and model, so 3 does have to start a
 * new conversation. It now says so first, and 1 and 2 do nothing.
 *
 * The catalog fixture is the real shape observed on the OpenCode server the
 * app was talking to: default `big-pickle`, list beginning with nemotron.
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

const CATALOG = [
  { id: 'opencode/nemotron-3-ultra-free', displayName: 'nemotron-3-ultra-free' },
  { id: 'opencode/muse-spark-1.3-contributor-free', displayName: 'muse-spark-1.3-contributor-free' },
  { id: 'opencode/big-pickle', displayName: 'big-pickle', isDefault: true },
];

const READY_AGENT = {
  harnessId: 'opencode',
  displayName: 'OpenCode',
  readiness: 'ready',
  enabled: true,
  capabilities: { commandDiscovery: 'none', executableCommands: false, modelSelection: 'per_session' },
  // The real inventory reports no models for OpenCode: its catalog is only
  // known once a session is open.
  models: [] as unknown[],
};

let inventoryItems: unknown[] = [READY_AGENT];

const catalogApi = await import('../ui/platform/tauri/harness/catalog.js');
mock.module('../ui/platform/tauri/harness/catalog.js', {
  exports: {
    ...catalogApi,
    getHarnessInventory: async () => ({ op: 'inventory.refresh', items: inventoryItems }),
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
const { resolveSessionTarget } = await import('../ui/features/conversations/session-target-public.js');

interface SessionRequest {
  conversationId: string | null;
  harnessId: string;
  modelId: string | null;
}

interface Mounted {
  root: Root;
  container: HTMLElement;
  requests: SessionRequest[];
  render: (next: Record<string, unknown>) => Promise<void>;
}

/** The composer as a docked prompt box on an open conversation. */
async function mountOnOpenChat(
  boundModelId: string | null,
  agents: unknown[] = [READY_AGENT],
): Promise<Mounted> {
  const container = browser.document.createElement('div') as unknown as HTMLElement;
  browser.document.body.appendChild(container as never);
  const requests: SessionRequest[] = [];
  inventoryItems = agents;
  resetReadyHarnesses();
  const root = createRoot(container);
  const props = {
    layout: 'docked',
    activeHarnessId: 'opencode',
    activeModelId: boundModelId,
    activeConversationId: 'conv_1',
    isWorking: false,
    isUnavailable: false,
    onLoadModels: async () => CATALOG,
    onEnsureSession: async (request: SessionRequest) => {
      requests.push(request);
      return { binding: { sessionId: 'conv_1' }, commands: [], models: CATALOG };
    },
    onSubmitText: async () => undefined,
    onInvokeCommand: async () => undefined,
    onInterrupt: async () => undefined,
    onOpenAgentSettings: () => undefined,
  };
  const render = async (next: Record<string, unknown>): Promise<void> => {
    await act(async () => {
      root.render(createElement(HarnessComposer as never, { ...props, ...next } as never));
      await new Promise((resolve) => browser.setTimeout(resolve, 0));
    });
  };
  await render({});
  return { root, container, requests, render };
}

function control(container: HTMLElement, label: string, selector = 'button'): HTMLElement | null {
  return ([...container.querySelectorAll(selector)].find(
    (node) => (node.getAttribute('aria-label') ?? node.textContent ?? '').includes(label),
  ) ?? null) as HTMLElement | null;
}

function click(container: HTMLElement, label: string, selector = 'button'): void {
  const node = control(container, label, selector);
  assert.ok(node, `no control matching ${label}`);
  act(() => { (node as unknown as { click: () => void }).click(); });
}

/** `submitRequest` documents itself as taking the same path as pressing Enter. */
async function send(view: Mounted, id: number, text: string): Promise<void> {
  await view.render({ submitRequest: { id, text }, onSubmitRequestHandled: () => undefined });
}

function targetOf(request: SessionRequest, boundModelId: string | null): string {
  return resolveSessionTarget(request, {
    conversationId: 'conv_1',
    harnessId: 'opencode',
    selectedModelId: boundModelId,
  }).kind;
}

test('clicking the model row already marked Selected continues the conversation', async () => {
  // This conversation stored no model, so the menu shows the agent default.
  const view = await mountOnOpenChat(null);

  click(view.container, 'Selected model');
  // With no stored model the row marked Selected is the agent default.
  click(view.container, 'Default', '[role="option"]');

  assert.equal(
    control(view.container, 'New chat'),
    null,
    'nothing changed, so nothing is asked',
  );

  await send(view, 1, 'and now?');
  const request = view.requests.at(-1)!;
  assert.equal(request.modelId, null, 'a model nobody changed does not travel');
  assert.equal(targetOf(request, null), 'resume');

  act(() => { view.root.unmount(); });
});

test('clicking the agent already selected continues the conversation', async () => {
  const view = await mountOnOpenChat('opencode/muse-spark-1.3-contributor-free', [
    { ...READY_AGENT, models: CATALOG },
  ]);

  click(view.container, 'Selected agent');
  click(view.container, 'OpenCode', '[role="option"]');

  await send(view, 2, 'follow-up');
  const request = view.requests.at(-1)!;
  assert.equal(
    request.modelId,
    'opencode/muse-spark-1.3-contributor-free',
    'the agent row must not reset the model to a catalog default',
  );
  assert.equal(targetOf(request, 'opencode/muse-spark-1.3-contributor-free'), 'resume');

  act(() => { view.root.unmount(); });
});

test('choosing another model asks first, and continuing stays in this chat', async () => {
  const view = await mountOnOpenChat('opencode/big-pickle');

  click(view.container, 'Selected model');
  click(view.container, 'muse-spark-1.3-contributor-free', '[role="option"]');

  const strip = view.container.textContent ?? '';
  assert.match(strip, /Start a new chat with muse-spark-1\.3-contributor-free\?/);

  click(view.container, 'Continue this chat');

  const modelControl = control(view.container, 'Selected model');
  assert.match(modelControl?.textContent ?? '', /muse-spark-1\.3-contributor-free/);

  await send(view, 3, 'Who created you?');
  const request = view.requests.at(-1)!;
  assert.equal(request.modelId, 'opencode/muse-spark-1.3-contributor-free');
  assert.equal(targetOf(request, 'opencode/muse-spark-1.3-contributor-free'), 'resume', 'the follow-up stays in this chat');

  act(() => { view.root.unmount(); });
});

test('continuing this chat preserves the chosen model across unrelated re-renders', async () => {
  const view = await mountOnOpenChat('opencode/big-pickle');

  click(view.container, 'Selected model');
  click(view.container, 'muse-spark-1.3-contributor-free', '[role="option"]');

  click(view.container, 'Continue this chat');

  const modelControl = control(view.container, 'Selected model');
  assert.match(modelControl?.textContent ?? '', /muse-spark-1\.3-contributor-free/);

  await view.render({});
  const modelControlAfterRender = control(view.container, 'Selected model');
  assert.match(modelControlAfterRender?.textContent ?? '', /muse-spark-1\.3-contributor-free/);

  act(() => { view.root.unmount(); });
});

test('confirming the switch starts a new chat with the next message, and says so', async () => {
  const view = await mountOnOpenChat('opencode/big-pickle');

  click(view.container, 'Selected model');
  click(view.container, 'muse-spark-1.3-contributor-free', '[role="option"]');
  click(view.container, 'New chat');

  assert.match(
    view.container.textContent ?? '',
    /Next message starts a new chat with/,
    'the consequence stays on screen until the message that carries it',
  );

  await send(view, 4, 'Who created you?');
  const request = view.requests.at(-1)!;
  assert.equal(request.modelId, 'opencode/muse-spark-1.3-contributor-free');
  assert.equal(targetOf(request, 'opencode/big-pickle'), 'create', 'asked for, and only then');

  act(() => { view.root.unmount(); });
});

test('a re-render carrying the binding cannot undo a confirmed switch', async () => {
  const view = await mountOnOpenChat('opencode/big-pickle');

  click(view.container, 'Selected model');
  click(view.container, 'muse-spark-1.3-contributor-free', '[role="option"]');
  click(view.container, 'New chat');

  // The workspace re-renders constantly: a conversation snapshot arrives, a
  // turn state changes. None of that is a new instruction.
  await view.render({ isWorking: false });

  await send(view, 5, 'Who created you?');
  assert.equal(view.requests.at(-1)!.modelId, 'opencode/muse-spark-1.3-contributor-free');

  act(() => { view.root.unmount(); });
});
