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
 * new conversation. It now says so first, and 1 and 2 do nothing. The only
 * alternative to a new chat is keeping the conversation exactly as it is.
 *
 * The catalog fixture is the real shape observed on the OpenCode server the
 * app was talking to: default `big-pickle`, list beginning with nemotron.
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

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

vi.mock('../../../../../platform/tauri/harness/catalog.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../platform/tauri/harness/catalog.js')>()),
  getHarnessInventory: async () => ({ op: 'inventory.refresh', items: inventoryItems }),
}));

vi.mock('../../../../../platform/tauri/harness/conversations.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../platform/tauri/harness/conversations.js')>()),
  listHarnessConversationPage: async () => ({ items: [], nextCursor: null }),
}));

const { HarnessComposer } = await import('../HarnessComposer.js');
const { resetReadyHarnesses } = await import('../../../../agents/public.js');
const { resolveSessionTarget } = await import('../../../session-target-public.js');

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
  /** The model the open chat's tab holds, which is what a send is resolved against. */
  tabModel: () => string | null;
}

/** The composer as a docked prompt box on an open conversation. */
async function mountOnOpenChat(
  boundModelId: string | null,
  agents: unknown[] = [READY_AGENT],
  options: { mirrorTabModel?: boolean; unbound?: boolean } = {},
): Promise<Mounted> {
  const container = document.createElement('div') as unknown as HTMLElement;
  document.body.appendChild(container as never);
  const requests: SessionRequest[] = [];
  inventoryItems = agents;
  resetReadyHarnesses();
  const root = createRoot(container);
  let tabModelId = boundModelId;
  const props = {
    layout: 'docked',
    activeHarnessId: 'opencode',
    activeModelId: boundModelId,
    // ConsoleComposerRegion writes every reported model into the open chat's
    // tab, which is what the composer then receives as `activeModelId`.
    onModelChange: (modelId: string | null) => {
      if (!options.mirrorTabModel) return;
      tabModelId = modelId;
      root.render(createElement(HarnessComposer as never, { ...props, activeModelId: tabModelId } as never));
    },
    activeConversationId: options.unbound ? null : 'conv_1',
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
      root.render(createElement(HarnessComposer as never, { ...props, activeModelId: tabModelId, ...next } as never));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  await render({});
  return { root, container, requests, render, tabModel: () => tabModelId };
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

test('choosing another model asks first, and keeping stays in this chat on its own model', async () => {
  const view = await mountOnOpenChat('opencode/big-pickle', [READY_AGENT], { mirrorTabModel: true });

  click(view.container, 'Selected model');
  click(view.container, 'muse-spark-1.3-contributor-free', '[role="option"]');

  const strip = view.container.textContent ?? '';
  assert.match(strip, /Start a new chat with muse-spark-1\.3-contributor-free\?/);

  click(view.container, 'Keep this chat');

  // A conversation cannot change model mid-flight, so the picker must not claim it did.
  const modelControl = control(view.container, 'Selected model');
  assert.match(modelControl?.textContent ?? '', /big-pickle/);

  await send(view, 3, 'Who created you?');
  const request = view.requests.at(-1)!;
  assert.equal(request.modelId, 'opencode/big-pickle');
  assert.equal(targetOf(request, view.tabModel()), 'resume', 'the follow-up stays in this chat');

  act(() => { view.root.unmount(); });
});

test('keeping this chat survives unrelated re-renders', async () => {
  const view = await mountOnOpenChat('opencode/big-pickle', [READY_AGENT], { mirrorTabModel: true });

  click(view.container, 'Selected model');
  click(view.container, 'muse-spark-1.3-contributor-free', '[role="option"]');

  click(view.container, 'Keep this chat');

  await view.render({});
  const modelControl = control(view.container, 'Selected model');
  assert.match(modelControl?.textContent ?? '', /big-pickle/);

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

test('with the real tab wiring, confirming a model switch still starts a new chat', async () => {
  const view = await mountOnOpenChat('opencode/big-pickle', [READY_AGENT], { mirrorTabModel: true });

  click(view.container, 'Selected model');
  click(view.container, 'muse-spark-1.3-contributor-free', '[role="option"]');
  click(view.container, 'New chat');

  await send(view, 6, 'Who created you?');
  const request = view.requests.at(-1)!;
  assert.equal(request.modelId, 'opencode/muse-spark-1.3-contributor-free');
  // The send is resolved against whatever the open chat's tab holds. It must
  // still be the conversation's own model, or the switch is silently dropped.
  assert.equal(view.tabModel(), 'opencode/big-pickle');
  assert.equal(targetOf(request, view.tabModel()), 'create');
  assert.equal(request.conversationId, 'conv_1');

  act(() => { view.root.unmount(); });
});

const CODEX_AGENT = {
  harnessId: 'codex',
  displayName: 'Codex',
  readiness: 'ready',
  enabled: true,
  capabilities: { commandDiscovery: 'none', executableCommands: false, modelSelection: 'per_session' },
  models: [] as unknown[],
};

/**
 * The incident behind "Codex, opencode/mimo-v2.6-flash-free": the pill named the
 * Codex agent but showed an OpenCode model id, while the model menu listed GPT
 * models. A pending agent or model pick had been written into a chat's tab, so
 * the chat no longer described its own conversation. Every sequence below once
 * left a tab holding another conversation's model.
 */
test('picking and switching between bound chats never rewrites a chat tab', async () => {
  const OPEN = 'opencode/mimo-v2.6-flash-free';
  const GPT = 'gpt-6.1-sol';
  const tabs: Record<'a' | 'b', { harness: string; model: string; conv: string }> = {
    a: { harness: 'opencode', model: OPEN, conv: 'conv_a' },
    b: { harness: 'codex', model: GPT, conv: 'conv_b' },
  };
  const loader = async (harness: string) => harness === 'codex'
    ? [{ id: GPT, displayName: 'GPT 6.1 Sol', isDefault: true }, { id: 'gpt-6-luna', displayName: 'GPT 6 Luna' }]
    : CATALOG;
  const sequences: string[][] = [
    ['switch:b', 'switch:a', 'switch:b'],
    ['pickCodex@a', 'new@a', 'switch:b', 'switch:a'],
    ['pickCodex@a', 'new@a', 'switch:b'],
    ['switch:b', 'pickOpen@b', 'new@b', 'switch:a', 'switch:b'],
    ['pickCodex@a', 'switch:b', 'switch:a'],
    ['pickCodex@a', 'keep@a', 'switch:b'],
  ];
  for (const sequence of sequences) {
    tabs.a = { harness: 'opencode', model: OPEN, conv: 'conv_a' };
    tabs.b = { harness: 'codex', model: GPT, conv: 'conv_b' };
    const view = await mountOnOpenChat(OPEN, [READY_AGENT, CODEX_AGENT]);
    let owner: 'a' | 'b' = 'a';
    // Each render gets a handler bound to the tab that owns the composer at that moment.
    const ownerProps = (own: 'a' | 'b') => ({
      activeHarnessId: tabs[own].harness, activeModelId: tabs[own].model, activeConversationId: tabs[own].conv,
      onLoadModels: loader,
      onModelChange: (modelId: string | null) => { tabs[own].model = String(modelId); },
    });
    await view.render(ownerProps(owner));
    for (const step of sequence) {
      const [op, arg] = step.split(/[:@]/);
      if (op === 'switch') owner = arg as 'a' | 'b';
      else if (op === 'pickCodex') { click(view.container, 'Selected agent'); click(view.container, 'Codex', '[role="option"]'); }
      else if (op === 'pickOpen') { click(view.container, 'Selected agent'); click(view.container, 'OpenCode', '[role="option"]'); }
      else if (op === 'new') click(view.container, 'New chat');
      else if (op === 'keep') click(view.container, 'Keep this chat');
      await view.render(ownerProps(owner));
      await view.render(ownerProps(owner));
    }
    const label = sequence.join(' > ');
    assert.equal(tabs.a.model, OPEN, `${label}: the OpenCode chat's tab was rewritten`);
    assert.equal(tabs.b.model, GPT, `${label}: the Codex chat's tab was rewritten`);
    const shown = view.container.textContent ?? '';
    assert.ok(owner === 'a' ? shown.includes(`OpenCode${OPEN}`) : shown.includes('CodexGPT 6.1 Sol'), `${label}: shows ${shown}`);
    act(() => { view.root.unmount(); });
  }
});
