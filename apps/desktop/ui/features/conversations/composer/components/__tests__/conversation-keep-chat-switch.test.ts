import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { test, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CATALOG = [
  { id: 'opencode/nemotron-3-ultra-free', displayName: 'nemotron-3-ultra-free' },
  { id: 'opencode/muse-spark-1.3-contributor-free', displayName: 'muse-spark-1.3-contributor-free' },
  { id: 'opencode/big-pickle', displayName: 'big-pickle', isDefault: true },
];

const OPENCODE_AGENT = {
  harnessId: 'opencode',
  displayName: 'OpenCode',
  readiness: 'ready',
  enabled: true,
  capabilities: { commandDiscovery: 'none', executableCommands: false, modelSelection: 'per_session' },
  models: [] as unknown[],
};

const CODEX_AGENT = {
  harnessId: 'codex',
  displayName: 'Codex',
  readiness: 'ready',
  enabled: true,
  capabilities: { commandDiscovery: 'none', executableCommands: false, modelSelection: 'per_session' },
  models: [] as unknown[],
};

let inventoryItems: unknown[] = [OPENCODE_AGENT, CODEX_AGENT];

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
}

async function mountOnOpenChat(boundModelId: string | null, agents: unknown[] = [OPENCODE_AGENT, CODEX_AGENT]): Promise<Mounted> {
  const container = document.createElement('div') as unknown as HTMLElement;
  document.body.appendChild(container as never);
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
      await new Promise((resolve) => setTimeout(resolve, 0));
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

async function send(view: Mounted, id: number, text: string): Promise<void> {
  await view.render({ submitRequest: { id, text }, onSubmitRequestHandled: () => undefined });
}

test('Keep this chat switches agent in-place when onKeepChatEngineChange is wired', async () => {
  const calls: Array<{ id: string; selection: { harnessId: string; modelId: string | null } }> = [];
  const view = await mountOnOpenChat('opencode/big-pickle');
  let activeHarness = 'opencode';
  let activeModel: string | null = 'opencode/big-pickle';
  const onKeepChatEngineChange = async (id: string, selection: { harnessId: string; modelId: string | null }) => {
    calls.push({ id, selection });
    activeHarness = selection.harnessId;
    activeModel = selection.modelId;
  };
  await view.render({ activeHarnessId: activeHarness, activeModelId: activeModel, onKeepChatEngineChange });

  click(view.container, 'Selected agent');
  click(view.container, 'Codex', '[role="option"]');
  assert.match(view.container.textContent ?? '', /Switch to Codex\?/);

  click(view.container, 'Keep this chat');
  await view.render({ activeHarnessId: activeHarness, activeModelId: activeModel, onKeepChatEngineChange });

  assert.deepEqual(calls, [{ id: 'conv_1', selection: { harnessId: 'codex', modelId: null } }]);
  assert.equal(control(view.container, 'New chat'), null, 'pending switch cleared after in-place update');

  await send(view, 10, 'continue here');
  const request = view.requests.at(-1)!;
  assert.equal(request.harnessId, 'codex');
  assert.equal(request.conversationId, 'conv_1');
  assert.equal(
    resolveSessionTarget(request, { conversationId: 'conv_1', harnessId: activeHarness, selectedModelId: activeModel }).kind,
    'resume',
  );
  act(() => { view.root.unmount(); });
});

test('Keep this chat switches model in-place for same agent without forking', async () => {
  const calls: Array<{ id: string; selection: { harnessId: string; modelId: string | null } }> = [];
  const view = await mountOnOpenChat('opencode/big-pickle', [OPENCODE_AGENT]);
  let activeModel: string | null = 'opencode/big-pickle';
  const onKeepChatEngineChange = async (id: string, selection: { harnessId: string; modelId: string | null }) => {
    calls.push({ id, selection });
    activeModel = selection.modelId;
  };
  await view.render({ activeModelId: activeModel, onKeepChatEngineChange });

  click(view.container, 'Selected model');
  click(view.container, 'muse-spark-1.3-contributor-free', '[role="option"]');
  click(view.container, 'Keep this chat');
  await view.render({ activeModelId: activeModel, onKeepChatEngineChange });

  assert.deepEqual(calls, [{ id: 'conv_1', selection: { harnessId: 'opencode', modelId: 'opencode/muse-spark-1.3-contributor-free' } }]);
  assert.equal(control(view.container, 'New chat'), null);
  act(() => { view.root.unmount(); });
});

test('Undo on armedSwitch cancels without calling onKeepChatEngineChange', async () => {
  const onKeepChatEngineChange = vi.fn(async () => undefined);
  const view = await mountOnOpenChat('opencode/big-pickle');
  await view.render({ onKeepChatEngineChange });

  click(view.container, 'Selected agent');
  click(view.container, 'Codex', '[role="option"]');
  click(view.container, 'New chat');
  assert.match(view.container.textContent ?? '', /Next message starts a new chat with/);

  click(view.container, 'Undo');
  assert.equal(onKeepChatEngineChange.mock.calls.length, 0);
  assert.equal(control(view.container, 'Undo'), null);
  assert.match(control(view.container, 'Selected agent')?.textContent ?? '', /OpenCode/);
  act(() => { view.root.unmount(); });
});

test('error from onKeepChatEngineChange surfaces in ErrorNotice without corrupting state', async () => {
  const onKeepChatEngineChange = vi.fn(async () => {
    throw Object.assign(new Error('busy'), { code: 'conversation_busy' });
  });
  const view = await mountOnOpenChat('opencode/big-pickle');
  await view.render({ onKeepChatEngineChange });

  click(view.container, 'Selected agent');
  click(view.container, 'Codex', '[role="option"]');
  click(view.container, 'Keep this chat');
  await view.render({ onKeepChatEngineChange });

  assert.equal(onKeepChatEngineChange.mock.calls.length, 1);
  assert.match(document.body.textContent ?? '', /Wait for the current response to finish/);
  assert.match(control(view.container, 'Selected agent')?.textContent ?? '', /OpenCode/);
  act(() => { view.root.unmount(); });
});

test('Keep this chat with lazy-loaded models resumes instead of forking on next send', async () => {
  const view = await mountOnOpenChat('opencode/big-pickle');
  let activeHarness = 'opencode';
  let activeModel: string | null = 'opencode/big-pickle';
  const onLoadModels = async (harnessId: string) => harnessId === 'codex'
    ? [{ id: 'gpt-6.1-sol', displayName: 'GPT 6.1 Sol', isDefault: true }]
    : CATALOG;
  const onKeepChatEngineChange = async (_id: string, selection: { harnessId: string; modelId: string | null }) => {
    activeHarness = selection.harnessId;
    activeModel = selection.modelId;
  };
  await view.render({ activeHarnessId: activeHarness, activeModelId: activeModel, onLoadModels, onKeepChatEngineChange });

  click(view.container, 'Selected agent');
  click(view.container, 'Codex', '[role="option"]');
  click(view.container, 'Keep this chat');
  await view.render({ activeHarnessId: activeHarness, activeModelId: activeModel, onLoadModels, onKeepChatEngineChange });
  await view.render({ activeHarnessId: activeHarness, activeModelId: activeModel, onLoadModels, onKeepChatEngineChange });

  assert.equal(activeHarness, 'codex');
  assert.equal(activeModel, null);
  assert.match(control(view.container, 'Selected model')?.textContent ?? '', /GPT 6\.1 Sol/);

  await send(view, 11, 'follow-up after lazy model load');
  const request = view.requests.at(-1)!;
  assert.equal(request.harnessId, 'codex');
  assert.equal(request.modelId, null, 'client-guessed default model must not trigger a fork');
  assert.equal(
    resolveSessionTarget(request, { conversationId: 'conv_1', harnessId: activeHarness, selectedModelId: activeModel }).kind,
    'resume',
  );
  act(() => { view.root.unmount(); });
});
