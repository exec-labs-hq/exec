// A focused Canvas never captures the prompt: the message is an ordinary chat message that carries the canvas context.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessInventoryItem } from '../../../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessComposerProps } from '../../model/contracts.js';
import { useHarnessComposerController } from '../useHarnessComposerController.js';

const harness = (harnessId: string, model: string) => ({
  harnessId, displayName: harnessId, readiness: 'ready', enabled: true,
  capabilities: { modelSelection: 'native_default_only', commandDiscovery: 'native', executableCommands: true },
  models: [{ id: model, displayName: model, isDefault: true }],
}) as unknown as HarnessInventoryItem;
const inventory = [harness('pi', 'pi-model'), harness('codex', 'code-model')];
vi.mock('../../../../agents/public.js', () => ({
  readLastChatAgent: () => null, rememberLastChatAgent: vi.fn(),
  useReadyHarnesses: () => ({ status: 'ready', items: inventory }),
}));

const ready = { binding: { sessionId: 'chat' }, models: [], commands: [{ id: 'status', slash: '/status', title: 'Status', executable: true }] };
const ensure = vi.fn(async () => ready as never);
const sendChat = vi.fn();
const invoke = vi.fn(async () => undefined);
const consume = vi.fn();
const canvasChip = { id: 'canvas:context', label: 'Onboarding', detail: 'Canvas: Onboarding', glyph: 'frame' as const,
  text: 'The person is looking at the Exec Canvas "Onboarding".' };
let seen: ReturnType<typeof useHarnessComposerController>;
let host: HTMLDivElement;
let root: Root;

function Probe({ harnessId = 'codex', focused = true }: { harnessId?: string; focused?: boolean }) {
  seen = useHarnessComposerController({
    activeHarnessId: harnessId, activeModelId: null, activeConversationId: 'chat', isWorking: false, isUnavailable: false,
    onLoadModels: async () => [], onEnsureSession: ensure, onSubmitText: sendChat, onInvokeCommand: invoke,
    onInterrupt: async () => undefined, onOpenAgentSettings: vi.fn(), onContextConsumed: consume,
    canvasContextTabId: focused ? 'canvas' : null, contextItems: focused ? [canvasChip] : [],
  } satisfies HarnessComposerProps);
  return <textarea ref={seen.input.inputRef} />;
}
const submit = () => act(async () => seen.form.onSubmit({ preventDefault: vi.fn() } as never));

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host); vi.clearAllMocks();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('with a Canvas focused a question goes to the chat, after the canvas context, and the composer stays ordinary', async () => {
  await act(async () => root.render(<Probe />));
  await act(async () => seen.input.onTextChange('What is a frame?'));
  expect(seen.input.disabled).toBe(false);
  expect(seen.input.placeholder ?? '').not.toContain('Onboarding');
  await submit();
  expect(ensure).toHaveBeenCalledOnce();
  expect(sendChat).toHaveBeenCalledOnce();
  expect(sendChat.mock.calls[0]![0]).toBe('The person is looking at the Exec Canvas "Onboarding".\n\n---\n\nWhat is a frame?');
  expect(sendChat.mock.calls[0]![3]).toBe(ready);
  expect(consume).toHaveBeenCalledOnce();
  expect(seen.input.text).toBe('');
});

test('with a Canvas focused a slash command still runs as a chat command', async () => {
  await act(async () => root.render(<Probe />));
  await act(async () => seen.input.onTextChange('/status'));
  expect(seen.commandPalette?.visibleCommands).toHaveLength(1);
  await submit();
  expect(invoke).toHaveBeenCalledWith('chat', 'status', '/status', null);
  expect(sendChat).not.toHaveBeenCalled();
});

test('a Canvas in focus does not change which agents the chat offers, Pi included', async () => {
  await act(async () => root.render(<Probe harnessId="pi" />));
  expect(seen.selector.inventory).toBe(inventory);
  expect(seen.selector.harnessId).toBe('pi');
});

test('without a focused Canvas the message is exactly what was typed', async () => {
  await act(async () => root.render(<Probe focused={false} />));
  await act(async () => seen.input.onTextChange('Hello'));
  await submit();
  expect(sendChat.mock.calls[0]![0]).toBe('Hello');
});
