import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessInventoryItem } from '../../../../../../../../packages/core/src/harness-host/protocol.js';
import { HarnessComposer } from '../HarnessComposer.js';

const readyHarnesses = {
  items: [{
    harnessId: 'codex',
    displayName: 'Codex',
    version: '1.0.0',
    readiness: 'ready',
    enabled: true,
    tier: 'A',
    description: 'Coding agent',
    configuration: [],
    capabilities: { modelSelection: 'native_default_only' },
    models: [],
  }] as unknown as HarnessInventoryItem[],
  status: 'ready' as const,
};

vi.mock('../../../../agents/public.js', () => ({
  HarnessIcon: () => null,
  readLastChatAgent: () => null,
  rememberLastChatAgent: vi.fn(),
  useReadyHarnesses: () => readyHarnesses,
}));

interface ComposerRenderInput {
  conversationId: string | null;
  isWorking: boolean;
  onInterrupt: (conversationId: string) => Promise<void>;
}

let host: HTMLDivElement;
let root: Root;

function cancelButton(): HTMLButtonElement {
  const button = host.querySelector('button[aria-label="Cancel running task"]');
  if (!(button instanceof HTMLButtonElement)) throw new Error('Expected a cancel button.');
  return button;
}

function stoppingButton(): HTMLButtonElement {
  const button = host.querySelector('button[aria-label="Stopping task"]');
  if (!(button instanceof HTMLButtonElement)) throw new Error('Expected a stopping button.');
  return button;
}

async function render({ conversationId, isWorking, onInterrupt }: ComposerRenderInput): Promise<void> {
  await act(async () => {
    root.render(
      <HarnessComposer
        activeHarnessId="codex"
        activeModelId={null}
        activeConversationId={conversationId}
        isWorking={isWorking}
        isUnavailable={false}
        onLoadModels={async () => []}
        onEnsureSession={async () => { throw new Error('This test does not submit a prompt.'); }}
        onSubmitText={async () => undefined}
        onInvokeCommand={async () => undefined}
        onInterrupt={onInterrupt}
        onOpenAgentSettings={() => undefined}
      />,
    );
    await Promise.resolve();
  });
}

async function click(button: HTMLButtonElement): Promise<void> {
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
}

function deferred(): {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
} {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

test('clicking Cancel immediately announces Stopping and prevents a duplicate interruption request', async () => {
  const request = deferred();
  const onInterrupt = vi.fn(() => request.promise);
  await render({ conversationId: 'conversation_1', isWorking: true, onInterrupt });

  await click(cancelButton());

  expect(onInterrupt).toHaveBeenCalledTimes(1);
  expect(onInterrupt).toHaveBeenCalledWith('conversation_1');
  expect(stoppingButton().textContent).toBe('Stopping');
  expect(stoppingButton().disabled).toBe(true);

  await click(stoppingButton());
  expect(onInterrupt).toHaveBeenCalledTimes(1);
});

test('an acknowledgement remains Stopping until durable conversation state is non-working', async () => {
  const request = deferred();
  const onInterrupt = vi.fn(() => request.promise);
  await render({ conversationId: 'conversation_1', isWorking: true, onInterrupt });

  await click(cancelButton());
  request.resolve();
  await act(async () => { await request.promise; });

  expect(stoppingButton().textContent).toBe('Stopping');

  await render({ conversationId: 'conversation_1', isWorking: false, onInterrupt });
  expect(host.querySelector('button[aria-label="Stopping task"]')).toBeNull();
  expect(host.querySelector('button[aria-label="Cancel running task"]')).toBeNull();
});

test('changing conversations clears a previous conversation cancellation intent', async () => {
  const request = deferred();
  const onInterrupt = vi.fn(() => request.promise);
  await render({ conversationId: 'conversation_1', isWorking: true, onInterrupt });

  await click(cancelButton());
  expect(stoppingButton().textContent).toBe('Stopping');

  await render({ conversationId: 'conversation_2', isWorking: true, onInterrupt });
  expect(host.querySelector('button[aria-label="Stopping task"]')).toBeNull();
  expect(cancelButton().disabled).toBe(false);
});

test('a failed interruption clears Stopping and reports a retryable error', async () => {
  const onInterrupt = vi.fn(async () => { throw new Error('The coding agent did not accept the stop request.'); });
  await render({ conversationId: 'conversation_1', isWorking: true, onInterrupt });

  await click(cancelButton());

  expect(document.body.textContent).toContain('Could not stop the task. Try again.');
  expect(host.querySelector('button[aria-label="Stopping task"]')).toBeNull();
  expect(cancelButton().disabled).toBe(false);
});

test('a failed interruption is not shown after changing conversations', async () => {
  const onInterrupt = vi.fn(async () => { throw new Error('The coding agent did not accept the stop request.'); });
  await render({ conversationId: 'conversation_1', isWorking: true, onInterrupt });

  await click(cancelButton());
  expect(document.body.textContent).toContain('Could not stop the task. Try again.');

  await render({ conversationId: 'conversation_2', isWorking: true, onInterrupt });
  expect(document.body.textContent).not.toContain('Could not stop the task. Try again.');
});

test('a newly opened managed agent session with null conversationId does not show a stopping failure', async () => {
  const onInterrupt = vi.fn(async () => undefined);
  await render({ conversationId: null, isWorking: false, onInterrupt });

  expect(document.body.textContent).not.toContain('Could not stop the task');
  expect(document.body.textContent).not.toContain('Could not stop the task. Try again.');
});

test('a failed interruption can be dismissed', async () => {
  const onInterrupt = vi.fn(async () => { throw new Error('The coding agent did not accept the stop request.'); });
  await render({ conversationId: 'conversation_1', isWorking: true, onInterrupt });

  await click(cancelButton());
  expect(document.body.textContent).toContain('Could not stop the task. Try again.');

  const dismiss = document.body.querySelector('[data-exec-toast] button[aria-label*="ismiss"]');
  if (!(dismiss instanceof HTMLButtonElement)) throw new Error('Expected a dismiss button on the error toast.');
  await click(dismiss);

  expect(document.body.textContent).not.toContain('Could not stop the task. Try again.');
});

