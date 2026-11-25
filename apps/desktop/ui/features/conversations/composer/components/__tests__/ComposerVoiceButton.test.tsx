import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessInventoryItem } from '../../../../../../../../packages/core/src/harness-host/protocol.js';
import { HarnessComposer } from '../HarnessComposer.js';

vi.mock('../../../../agents/public.js', () => ({
  HarnessIcon: () => null,
  readLastChatAgent: () => null,
  rememberLastChatAgent: vi.fn(),
  useReadyHarnesses: () => ({ items: [] as HarnessInventoryItem[], status: 'ready' as const }),
}));

let host: HTMLDivElement;
let root: Root;

async function render(voice?: { live: boolean; onToggle: () => void; labels: { talk: string; end: string } }, compact = false): Promise<void> {
  await act(async () => {
    root.render(
      <HarnessComposer
        activeHarnessId="codex"
        activeModelId={null}
        activeConversationId={null}
        isWorking={false}
        isUnavailable={false}
        onLoadModels={async () => []}
        onEnsureSession={async () => { throw new Error('This test does not submit a prompt.'); }}
        onSubmitText={async () => undefined}
        onInvokeCommand={async () => undefined}
        onInterrupt={async () => undefined}
        onOpenAgentSettings={() => undefined}
        voice={voice}
        {...(compact ? { density: 'compact' } : {})}
      />,
    );
    await Promise.resolve();
  });
}

const labels = { talk: 'Start voice', end: 'End call' };
const voiceButton = (label: string): HTMLButtonElement | null => host.querySelector(`button[aria-label="${label}"]`);

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('the Start voice button runs the shared toggle and does not open its own surface', async () => {
  const onToggle = vi.fn();
  await render({ live: false, onToggle, labels });
  await act(async () => { voiceButton('Start voice')?.click(); });
  expect(onToggle).toHaveBeenCalledOnce();
  expect(host.querySelector('[role=dialog]')).toBeNull();
  expect(host.textContent).not.toContain('Open workspace');
});

test('during a call the same button ends it', async () => {
  await render({ live: true, onToggle: vi.fn(), labels });
  expect(voiceButton('End call')?.getAttribute('aria-pressed')).toBe('true');
  expect(voiceButton('Start voice')).toBeNull();
});

test('with voice off there is no button', async () => {
  await render(undefined);
  expect(voiceButton('Start voice')).toBeNull();
});

test('the button uses labels supplied by the shared Voice owner', async () => {
  await render({ live: false, onToggle: vi.fn(), labels: { talk: 'Begin speaking', end: 'Stop speaking' } });
  expect(voiceButton('Begin speaking')).not.toBeNull();
  expect(voiceButton('Start voice')).toBeNull();
});

test('a compact editor composer keeps Voice reachable after the input loses focus', async () => {
  const onToggle = vi.fn();
  await render({ live: false, onToggle, labels }, true);
  const input = host.querySelector('textarea')!;
  await act(async () => { input.focus(); input.blur(); });
  const voice = voiceButton('Start voice')!;
  expect(voice.closest('[data-composer-actions]')?.className).toContain('opacity-100');
  await act(async () => voice.click());
  expect(onToggle).toHaveBeenCalledOnce();
});
