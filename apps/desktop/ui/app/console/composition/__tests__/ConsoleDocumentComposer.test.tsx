import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { ConsoleComposerSurface, type ConsoleComposerSurfaceProps } from '../ConsoleComposerSurface.js';

const ready = { status: 'ready', items: [{
  harnessId: 'codex', displayName: 'Codex', capabilities: { modelSelection: 'native_default_only' },
  models: [{ id: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol' }],
}] as unknown as HarnessInventoryItem[] };
vi.mock('../../../../features/agents/public.js', () => ({
  HarnessIcon: () => null, useReadyHarnesses: () => ready,
  readLastChatAgent: () => null, rememberLastChatAgent: vi.fn(),
}));

test('the real dock keeps one draft-bearing composer across chat and document destinations', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const ensure = vi.fn();
  const chatSend = vi.fn();
  const documentSend = vi.fn(async () => undefined);
  const props: ConsoleComposerSurfaceProps = {
    active: true, dockRef: createRef(), dockInsets: { left: 0, right: 0 },
    sidebarOpen: false, showRight: false, voiceMode: false, hasTaskConversation: false, hasActiveThread: true,
    task: { scopeId: null, runtime: {} as ConsoleComposerSurfaceProps['task']['runtime'] },
    voice: {} as ConsoleComposerSurfaceProps['voice'],
    conversation: {
      activeHarnessId: 'codex', activeModelId: 'gpt-6.1-sol', activeConversationId: 'chat',
      isWorking: false, isUnavailable: false,
      onLoadModels: async () => [], onEnsureSession: ensure, onSubmitText: chatSend,
      onInvokeCommand: vi.fn(), onInterrupt: vi.fn(), onOpenAgentSettings: vi.fn(),
      initialText: 'Write a brief essay about AI agents.',
    },
  };
  try {
    await act(async () => root.render(<ConsoleComposerSurface {...props} />));
    const input = host.querySelector('textarea');
    expect(input?.value).toContain('AI agents');
    const aimed = { ...props, conversation: { ...props.conversation,
      documentTarget: { tabId: 'doc', title: 'Essay.md', busy: false, onSubmit: documentSend },
    } };
    await act(async () => root.render(<ConsoleComposerSurface {...aimed} />));
    expect(host.querySelector('textarea')).toBe(input);
    expect(input?.value).toContain('AI agents');
    expect(input?.placeholder).toContain('Essay.md');
    await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(documentSend).toHaveBeenCalledWith(expect.objectContaining({ harnessId: 'codex', modelId: 'gpt-6.1-sol', instruction: 'Write a brief essay about AI agents.' }));
    expect(ensure).not.toHaveBeenCalled();
    expect(chatSend).not.toHaveBeenCalled();
    expect(input?.value).toBe('');
    await act(async () => root.render(<ConsoleComposerSurface {...props} />));
    expect(host.querySelector('textarea')).toBe(input);
    expect(input?.value).toBe('');
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test('a running document request is cancelled from the prompt box, with or without a chat open', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const stop = vi.fn();
  const interrupt = vi.fn(async () => undefined);
  const surface = (activeConversationId: string | null) => ({
    active: true, dockRef: createRef(), dockInsets: { left: 0, right: 0 },
    sidebarOpen: false, showRight: false, voiceMode: false, hasTaskConversation: false, hasActiveThread: true,
    task: { scopeId: null, runtime: {} }, voice: {},
    conversation: {
      activeHarnessId: 'codex', activeModelId: 'gpt-6.1-sol', activeConversationId,
      isWorking: false, isUnavailable: false, onLoadModels: async () => [], onEnsureSession: vi.fn(),
      onSubmitText: vi.fn(), onInvokeCommand: vi.fn(), onInterrupt: interrupt, onOpenAgentSettings: vi.fn(),
      documentTarget: { tabId: 'doc', title: 'Essay.md', busy: true, onStop: stop, onSubmit: vi.fn(async () => undefined) },
    },
  }) as unknown as ConsoleComposerSurfaceProps;
  const cancel = () => host.querySelector<HTMLButtonElement>('button[aria-label="Cancel running task"]');
  try {
    for (const chat of ['chat', null]) {
      await act(async () => root.render(<ConsoleComposerSurface {...surface(chat)} />));
      await act(async () => cancel()!.click());
    }
    expect(stop).toHaveBeenCalledTimes(2);
    expect(interrupt).not.toHaveBeenCalled();
    await act(async () => root.render(<ConsoleComposerSurface {...surface('chat')} conversation={{
      ...surface('chat').conversation, documentTarget: { tabId: 'doc', title: 'Essay.md', busy: false, onSubmit: vi.fn(async () => undefined) } }} />));
    expect(cancel()).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test('a focused Canvas keeps the ordinary draft-bearing composer and sends to the chat', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const ensure = vi.fn(async () => ({ binding: { sessionId: 'chat' }, models: [], commands: [] }));
  const chatSend = vi.fn();
  const props = {
    active: true, dockRef: createRef(), dockInsets: { left: 0, right: 0 },
    sidebarOpen: false, showRight: false, voiceMode: false, hasTaskConversation: false, hasActiveThread: true,
    task: { scopeId: null, runtime: {} }, voice: {},
    conversation: {
      activeHarnessId: 'codex', activeModelId: 'gpt-6.1-sol', activeConversationId: 'chat',
      isWorking: false, isUnavailable: false, onLoadModels: async () => [], onEnsureSession: ensure,
      onSubmitText: chatSend, onInvokeCommand: vi.fn(), onInterrupt: vi.fn(), onOpenAgentSettings: vi.fn(),
      initialText: 'Design a pricing page.',
      canvasContextTabId: 'canvas',
    },
  } as unknown as ConsoleComposerSurfaceProps;
  try {
    await act(async () => root.render(<ConsoleComposerSurface {...props} />));
    const input = host.querySelector('textarea');
    expect(input?.placeholder ?? '').not.toContain('Pricing');
    await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(ensure).toHaveBeenCalledOnce();
    expect(chatSend.mock.calls[0]?.[0]).toBe('Design a pricing page.');
  } finally { await act(async () => root.unmount()); host.remove(); }
});
