/**
 * Sending into a saved conversation must continue that conversation.
 *
 * The defect this pins: a saved conversation stores a null model, the composer's
 * model catalog resolves asynchronously and seeds a concrete default into its own
 * state, and the send then no longer matched the open chat's binding. The caller
 * responded by creating a different conversation and sending there, with no error
 * and no visible sign. Whether it happened depended on whether the catalog had
 * resolved yet, which is why it looked intermittent.
 *
 * Two things are proven here: the composer names the conversation it is aiming
 * at and does not pass a model nobody chose, and the resolver resumes that
 * conversation rather than replacing it.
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
  { id: 'sonnet', displayName: 'Sonnet', isDefault: true },
  { id: 'opus', displayName: 'Opus' },
];

const READY_AGENT = {
  harnessId: 'pi',
  displayName: 'Pi',
  readiness: 'ready',
  enabled: true,
  capabilities: { commandDiscovery: 'none', executableCommands: false, modelSelection: 'per_session' },
  models: [] as unknown[],
};

const catalogApi = await import('../ui/platform/tauri/harness/catalog.js');
mock.module('../ui/platform/tauri/harness/catalog.js', {
  exports: {
    ...catalogApi,
    getHarnessInventory: async () => ({ op: 'inventory.refresh', items: [READY_AGENT] }),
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
const {
  resolveSessionTarget,
  SessionTargetMismatchError,
} = await import('../ui/features/conversations/session-target-public.js');

interface MountedComposer {
  root: Root;
  container: HTMLElement;
  requests: Array<{ conversationId: string | null; harnessId: string; modelId: string | null }>;
  render: (next: Record<string, unknown>) => Promise<void>;
}

async function mountBoundComposer(
  overrides: Record<string, unknown> = {},
): Promise<MountedComposer> {
  const container = browser.document.createElement('div') as unknown as HTMLElement;
  browser.document.body.appendChild(container as never);
  const requests: MountedComposer['requests'] = [];
  resetReadyHarnesses();
  const root = createRoot(container);
  const props = {
    layout: 'docked',
    activeHarnessId: 'pi',
    // The saved conversation stores no model: the harness native default.
    activeModelId: null,
    activeConversationId: 'conv_saved',
    isWorking: false,
    isUnavailable: false,
    // Resolves after mount, exactly like the real catalog fetch.
    onLoadModels: async () => CATALOG,
    onEnsureSession: async (request: MountedComposer['requests'][number]) => {
      requests.push(request);
      return { binding: { sessionId: 'conv_saved' }, commands: [], models: CATALOG };
    },
    onSubmitText: async () => undefined,
    onInvokeCommand: async () => undefined,
    onInterrupt: async () => undefined,
    onOpenAgentSettings: () => undefined,
    ...overrides,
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

/**
 * Send through the composer's one send path.
 *
 * `submitRequest` is documented as taking the same route as pressing Enter, so
 * this exercises the real path without depending on synthetic key events.
 */
async function send(view: MountedComposer, text: string): Promise<void> {
  await view.render({ submitRequest: { id: 1, text }, onSubmitRequestHandled: () => undefined });
}

test('a send into a saved conversation with no stored model names that conversation and chooses no model', async () => {
  const view = await mountBoundComposer();

  await send(view, 'continue please');

  assert.equal(view.requests.length, 1, 'one send is one session request');
  const request = view.requests[0]!;
  assert.equal(
    request.conversationId,
    'conv_saved',
    'the destination is carried, not inferred from incidental fields',
  );
  assert.equal(
    request.modelId,
    null,
    'a model the catalog resolved on its own is not a choice and must not travel as one',
  );
  assert.equal(
    resolveSessionTarget(request, {
      conversationId: 'conv_saved',
      harnessId: 'pi',
      selectedModelId: null,
    }).kind,
    'resume',
    'the saved conversation continues',
  );

  act(() => { view.root.unmount(); });
});

test('a deliberate model change on a bound conversation still starts a new one', () => {
  const target = resolveSessionTarget(
    { conversationId: 'conv_saved', harnessId: 'pi', modelId: 'opus' },
    { conversationId: 'conv_saved', harnessId: 'pi', selectedModelId: 'sonnet' },
  );
  assert.deepEqual(target, { kind: 'create', harnessId: 'pi', modelId: 'opus' });
});

test('a deliberate agent change on a bound conversation still starts a new one', () => {
  const target = resolveSessionTarget(
    { conversationId: 'conv_saved', harnessId: 'codex', modelId: null },
    { conversationId: 'conv_saved', harnessId: 'pi', selectedModelId: null },
  );
  assert.deepEqual(target, { kind: 'create', harnessId: 'codex', modelId: null });
});

test('a stored model resumes when the same model is named', () => {
  const target = resolveSessionTarget(
    { conversationId: 'conv_saved', harnessId: 'pi', modelId: 'sonnet' },
    { conversationId: 'conv_saved', harnessId: 'pi', selectedModelId: 'sonnet' },
  );
  assert.deepEqual(target, { kind: 'resume', conversationId: 'conv_saved' });
});

test('a send aimed at a conversation that is not open fails instead of landing somewhere else', () => {
  assert.throws(
    () => resolveSessionTarget(
      { conversationId: 'conv_other', harnessId: 'pi', modelId: null },
      { conversationId: 'conv_saved', harnessId: 'pi', selectedModelId: null },
    ),
    SessionTargetMismatchError,
  );
});

test('an unbound draft creates', () => {
  const target = resolveSessionTarget(
    { conversationId: null, harnessId: 'pi', modelId: 'sonnet' },
    { conversationId: null, harnessId: null, selectedModelId: null },
  );
  assert.deepEqual(target, { kind: 'create', harnessId: 'pi', modelId: 'sonnet' });
});
