/**
 * A send that fails must say so.
 *
 * The defect these tests prevent: `sendComposer` ended in an empty `catch`, so
 * a rejected send produced no message, no error, and no state change. Pressing
 * Enter looked identical to the application ignoring the person. On 2026-09-05
 * that silence turned a one-line agent error into a multi-hour investigation,
 * because the native layer had already produced a perfectly readable
 * explanation and the renderer discarded it.
 *
 * The contract proven here: every admitted send reaches exactly one visible
 * outcome, the draft always survives a failure, and the retry cannot quietly
 * change where the message goes.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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

/** The exact user-safe message the native layer produced for the Pi failure. */
const NATIVE_MESSAGE = 'Exec could not start a Pi session in this worktree.';

const DRAFT = 'Summarize the release notes.';

interface Destination {
  readonly conversationId: string | null;
  readonly harnessId: string | null;
  readonly modelId: string | null;
}

interface Attempt {
  readonly text: string;
  readonly sessionId: string;
}

interface View {
  root: Root;
  container: HTMLElement;
  attempts: Attempt[];
  destinations: Destination[];
  render: (next: Record<string, unknown>) => Promise<void>;
  alert: () => HTMLElement | null;
  alertText: () => string;
  retry: () => Promise<void>;
  clickInBanner: (name: string) => Promise<void>;
  textarea: () => HTMLTextAreaElement;
}

/**
 * One mounted composer whose send outcome the test controls.
 *
 * Sends are driven through `submitRequest`, the same one-shot channel the
 * review surface uses. It runs the identical `sendComposer` path a typed Enter
 * runs, so a test never has to simulate a keystroke to exercise a real send.
 */
async function mount(options: {
  failWith?: unknown;
  failTimes?: number;
  contextItems?: unknown[];
  props?: Record<string, unknown>;
} = {}): Promise<View> {
  const container = browser.document.createElement('div') as unknown as HTMLElement;
  browser.document.body.appendChild(container as never);
  const attempts: Attempt[] = [];
  const destinations: Destination[] = [];
  let remainingFailures = options.failWith === undefined
    ? 0
    : options.failTimes ?? Number.POSITIVE_INFINITY;

  const base = {
    layout: 'docked',
    activeHarnessId: 'codex',
    activeModelId: 'gpt-5',
    activeConversationId: 'conv_1',
    isWorking: false,
    isUnavailable: false,
    onLoadModels: async () => READY_AGENT.models,
    onEnsureSession: async (request: Destination) => {
      destinations.push(request);
      return { binding: { sessionId: 'conv_1' }, commands: [], models: READY_AGENT.models };
    },
    onSubmitText: async (
      text: string,
      _pastedText: readonly { text: string }[],
      _displayText: string,
      ready: { binding: { sessionId: string } },
    ) => {
      if (remainingFailures > 0) {
        remainingFailures -= 1;
        throw options.failWith;
      }
      attempts.push({ text, sessionId: ready.binding.sessionId });
    },
    onInvokeCommand: async () => undefined,
    onInterrupt: async () => undefined,
    onOpenAgentSettings: () => undefined,
    ...(options.contextItems ? { contextItems: options.contextItems } : {}),
  };

  resetReadyHarnesses();
  const root = createRoot(container);
  const render = async (next: Record<string, unknown>): Promise<void> => {
    await act(async () => {
      root.render(createElement(HarnessComposer as never, { ...base, ...options.props, ...next }));
      await new Promise((resolve) => browser.setTimeout(resolve, 0));
    });
  };
  await render({});

  const alert = (): HTMLElement | null =>
    container.querySelector('[role="alert"]') as HTMLElement | null;

  const textarea = (): HTMLTextAreaElement =>
    container.querySelector('textarea') as unknown as HTMLTextAreaElement;

  /** Click a control inside the error banner by its visible or accessible name. */
  const clickInBanner = async (name: string): Promise<void> => {
    const banner = alert();
    assert.ok(banner, `"${name}" needs an error to act on`);
    const button = [...banner.querySelectorAll('button')].find((candidate) => {
      const element = candidate as unknown as HTMLElement;
      // Astryx names a dismiss control "Dismiss {title}", so match the label's leading words.
      const label = element.getAttribute('aria-label') ?? '';
      return (element.textContent ?? '').includes(name)
        || label === name
        || label.startsWith(`${name} `);
    });
    assert.ok(button, `the error offers ${name}`);
    await act(async () => {
      (button as unknown as HTMLElement).click();
      await new Promise((resolve) => browser.setTimeout(resolve, 0));
    });
  };

  const retry = (): Promise<void> => clickInBanner('Try again');

  return {
    root,
    container,
    attempts,
    destinations,
    render,
    alert,
    alertText: () => alert()?.textContent ?? '',
    retry,
    clickInBanner,
    textarea,
  };
}

test('composer send failure shows a scoped error without backend diagnostics', async () => {
  // Native errors are diagnostic data. The composer supplies its own recovery copy.
  const view = await mount({ failWith: { code: 'harness_request_failed', message: NATIVE_MESSAGE, retryable: true } });

  await view.render({ submitRequest: { id: 1, text: DRAFT } });

  assert.equal(view.attempts.length, 0, 'nothing was sent');
  const banner = view.alert();
  assert.ok(banner, 'a failed send must produce a visible alert, not silence');
  assert.match(view.alertText(), /Couldn’t send that message/, 'the person is told what failed');
  assert.doesNotMatch(view.alertText(), new RegExp(NATIVE_MESSAGE), 'backend diagnostics stay out of the UI');

  act(() => { view.root.unmount(); });
});

test('composer send failure preserves the draft and its attached context', async () => {
  const finding = {
    id: 'review:c1',
    label: 'session.ts:12',
    detail: 'Unbounded retry',
    text: 'AI review finding',
  };
  let cleared = 0;
  const view = await mount({
    failWith: new Error(NATIVE_MESSAGE),
    contextItems: [finding],
    props: { initialText: DRAFT, onContextConsumed: () => { cleared += 1; } },
  });

  assert.equal(view.textarea().value, DRAFT, 'the draft starts populated');
  await view.render({ submitRequest: { id: 1, text: DRAFT } });

  assert.ok(view.alert(), 'the failure is visible');
  assert.equal(view.textarea().value, DRAFT, 'nothing typed is ever lost to a failure');
  assert.equal(cleared, 0, 'attached context survives a failed send');

  act(() => { view.root.unmount(); });
});

test('composer retry resends the same text to the same destination', async () => {
  // Fails once, then succeeds, so the retry's own outcome is observable.
  const view = await mount({ failWith: new Error(NATIVE_MESSAGE), failTimes: 1 });

  await view.render({ submitRequest: { id: 1, text: DRAFT } });
  assert.ok(view.alert(), 'the first attempt failed visibly');

  await view.retry();

  assert.equal(view.attempts.length, 1, 'the retry sent the message');
  assert.equal(view.attempts[0]!.text, DRAFT, 'the retry sends what the person wrote, unchanged');
  assert.equal(view.attempts[0]!.sessionId, 'conv_1', 'the retry stays on the same conversation');
  assert.equal(view.destinations.length, 2, 'both attempts resolved a destination');
  assert.deepEqual(
    view.destinations[1],
    view.destinations[0],
    'a retry can never silently change the conversation, agent, or model',
  );
  assert.equal(view.alert(), null, 'a successful retry clears the error');

  act(() => { view.root.unmount(); });
});

test('composer error clears on a successful send and on dismiss', async () => {
  const view = await mount({ failWith: new Error(NATIVE_MESSAGE), failTimes: 1 });

  await view.render({ submitRequest: { id: 1, text: DRAFT } });
  assert.ok(view.alert(), 'the failure is visible');

  // A person who has read the error can put it away without retrying.
  await view.clickInBanner('Dismiss');
  assert.equal(view.alert(), null, 'dismiss clears the error');

  // A later successful send leaves no error behind.
  await view.render({ submitRequest: { id: 2, text: DRAFT } });
  assert.equal(view.attempts.length, 1, 'the second send succeeded');
  assert.equal(view.alert(), null, 'a successful send shows no error');

  act(() => { view.root.unmount(); });
});

test('composer error does not follow the person to another conversation', async () => {
  // An error belongs to the conversation it happened in. Carrying it across
  // would accuse a healthy conversation of a failure that was not its own.
  const view = await mount({ failWith: new Error(NATIVE_MESSAGE) });

  await view.render({ submitRequest: { id: 1, text: DRAFT } });
  assert.ok(view.alert(), 'the failure is visible on the conversation that failed');

  await view.render({ activeConversationId: 'conv_2' });
  assert.equal(view.alert(), null, 'opening another conversation clears it');

  act(() => { view.root.unmount(); });
});

test('composer clears a stale error as soon as the draft is edited', async () => {
  // Behavioural coverage is not possible for this one rule: React 19 does not
  // deliver onChange for a dispatched input event under happy-dom, proven with
  // a plain controlled textarea, which is why no test in this suite types. The
  // rule is asserted where it lives instead, so a future edit that drops it
  // still fails a test rather than silently leaving stale errors on screen.
  const source = await readFile(
    new URL('../ui/features/conversations/composer/hooks/useComposerAttachmentInput.ts', import.meta.url),
    'utf8',
  );
  const handler = source.slice(source.indexOf('const handleTextChange'));
  const body = handler.slice(0, handler.indexOf('\n  };'));
  assert.match(body, /onClearSendError\(\)/, 'editing the draft clears the stale error');
  assert.equal(
    body.match(/onClearSendError\(\)/g)?.length,
    2,
    'both draft-edit paths clear it, including the one that promotes a pasted path',
  );
});

test('composer shows a failed voice send through the same surface', async () => {
  // Speech took a different route to the harness and failed just as silently.
  const handled: number[] = [];
  const view = await mount({ props: { onSendFailureHandled: (id: number) => { handled.push(id); } } });

  await view.render({ sendFailure: { id: 1, message: NATIVE_MESSAGE, text: 'Read the release notes.' } });

  assert.ok(view.alert(), 'a spoken task that failed is as visible as a typed one');
  assert.match(view.alertText(), new RegExp(NATIVE_MESSAGE));
  assert.deepEqual(handled, [1], 'the failure is answered once so it cannot be shown again');

  // The spoken words are what a retry must resend, never the empty draft.
  await view.retry();
  assert.equal(view.attempts.length, 1, 'the retry sent the spoken task');
  assert.equal(view.attempts[0]!.text, 'Read the release notes.', 'a retry resends what was said');

  // A re-render carrying the same failure must not resurrect a dismissed error.
  await view.render({ sendFailure: { id: 1, message: NATIVE_MESSAGE, text: 'Read the release notes.' } });
  assert.deepEqual(handled, [1], 'one failure is answered exactly once');

  act(() => { view.root.unmount(); });
});
