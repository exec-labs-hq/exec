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

async function render(voice?: { live: boolean; onToggle: () => void; labels: { talk: string; end: string } }): Promise<void> {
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
      />,
    );
    await Promise.resolve();
  });
}

const labels = { talk: 'Talk to Baymax', end: 'End Baymax call' };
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

test('the Talk to Baymax button runs the shared toggle and does not open its own surface', async () => {
  const onToggle = vi.fn();
  await render({ live: false, onToggle, labels });
  await act(async () => { voiceButton('Talk to Baymax')?.click(); });
  expect(onToggle).toHaveBeenCalledOnce();
  expect(host.textContent).not.toMatch(/Start voice|Open workspace/);
});

test('during a call the same button ends it', async () => {
  await render({ live: true, onToggle: vi.fn(), labels });
  expect(voiceButton('End Baymax call')?.getAttribute('aria-pressed')).toBe('true');
  expect(voiceButton('Talk to Baymax')).toBeNull();
});

test('with voice off there is no button', async () => {
  await render(undefined);
  expect(voiceButton('Talk to Baymax')).toBeNull();
});

test('the button is named for the voice it was given, so a chosen voice is never called Baymax', async () => {
  await render({ live: false, onToggle: vi.fn(), labels: { talk: 'Talk to Willow', end: 'End Willow call' } });
  expect(voiceButton('Talk to Willow')).not.toBeNull();
  expect(voiceButton('Talk to Baymax')).toBeNull();
});
