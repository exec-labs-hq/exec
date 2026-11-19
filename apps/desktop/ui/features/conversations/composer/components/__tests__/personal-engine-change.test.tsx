import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import type { AvailableHarness } from '../../../../../entities/harness/model/inventory.js';
import type { SessionReadyResult } from '../../../../../../../../packages/core/src/harness-host/protocol.js';
import type { TaskComposerProps } from '../../../../tasks/components/TaskComposer.js';
import { TaskComposer } from '../../../../tasks/components/TaskComposer.js';

const inventory = vi.hoisted(() => [] as AvailableHarness[]);
vi.mock('../../../../agents/public.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../agents/public.js')>(),
  useReadyHarnesses: () => ({ items: inventory, status: 'ready' }),
}));
vi.mock('../../../../orchestration/public.js', () => ({
  useConversationSwarm: () => undefined, useSwarmAvailability: () => ({}),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
type Selection = { harnessId: string; modelId: string | null };
type WithEngine = TaskComposerProps & { activeTaskPurpose?: 'personal' | null; onEngineChange: (id: string, next: Selection) => Promise<void> };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); inventory.splice(0); });
function agent(harnessId: string): AvailableHarness {
  return { harnessId, displayName: harnessId.toUpperCase(), tier: 'A', detected: true, readiness: 'ready',
    adapterVersion: 'test', configuration: [],
    capabilities: { authentication: 'none', modelSelection: 'new_session', commandDiscovery: 'none', executableCommands: false,
      approvals: 'none', persistentSessions: true, interrupt: true, questions: false, pluginsOrExtensions: false,
      terminalAssistantContract: 'optional', nativeReconciliation: 'none' },
    models: [{ id: `${harnessId}:default`, displayName: `${harnessId} Default`, isDefault: true },
      { id: `${harnessId}:other`, displayName: `${harnessId} Other`, isDefault: false }],
  };
}
async function mount() {
  inventory.push(agent('codex'), agent('pi'));
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  cleanups.push(async () => { await act(async () => root.unmount()); host.remove(); });
  const change = vi.fn(async () => {});
  const ensure = vi.fn<WithEngine['onEnsureTaskSession']>();
  const submit = vi.fn<WithEngine['onSubmitText']>();
  let props: WithEngine = {
    accountId: 'account-a', scopeId: 'bot-scope', layout: 'docked', reuseActiveConversation: true, activeTaskPurpose: 'personal',
    activeTaskConversationId: 'bot-1', activeTaskConversationState: 'idle', storageStalled: false,
    activeTaskSnapshot: { binding: { id: 'bot-1', threadId: 'bot-scope', title: 'Research', harnessId: 'codex',
      selectedModelId: 'codex:default', nativeSessionId: 'native-1', adapterVersion: 'test', state: 'idle',
      createdAt: 1, updatedAt: 1, lastSequence: 3 }, items: [], turns: [] },
    activeTaskReady: undefined, onLoadModels: async (_scope, id) => inventory.find(item => item.harnessId === id)?.models ?? [],
    onEnsureTaskSession: ensure, onSubmitText: submit, onInvokeCommand: vi.fn(), onInterrupt: vi.fn(), onOpenAgentSettings: vi.fn(),
    draftContextId: 'bot-1', draftRequest: { id: 1, targetTabId: 'bot-1', text: 'Keep my draft', replace: true,
      attachments: [{ id: 'notes', kind: 'pasted-text', name: 'Pasted text.txt', text: 'Saved notes' }] },
    onDraftRequestHandled: vi.fn(),
    onEngineChange: async (id, next) => {
      const account = props.accountId;
      await change();
      if (props.accountId !== account || props.activeTaskConversationId !== id) return;
      const snapshot = props.activeTaskSnapshot!;
      props = { ...props, activeTaskSnapshot: { ...snapshot, binding: { ...snapshot.binding,
        harnessId: next.harnessId, selectedModelId: next.modelId } } };
      root.render(<TaskComposer {...props} />);
    },
  };
  const applied = vi.fn(props.onEngineChange);
  props.onEngineChange = applied;
  ensure.mockImplementation(async (_scope, request, reuse) => {
    expect(reuse).toBe(true);
    const binding = props.activeTaskSnapshot!.binding;
    expect(request).toEqual({ conversationId: binding.id, harnessId: binding.harnessId, modelId: binding.selectedModelId });
    const harness = inventory.find(item => item.harnessId === binding.harnessId)!;
    return { op: 'session.ready', reused: true, binding: { sessionId: binding.id, threadId: binding.threadId,
      harnessId: binding.harnessId, modelId: binding.selectedModelId, nativeSessionId: 'native', worktreePath: '/private/bot',
      adapterVersion: 'test', bindingGeneration: 2, phase: 'idle' }, models: harness.models,
      capabilities: harness.capabilities, commands: [] } satisfies SessionReadyResult;
  });
  const render = async (next: Partial<WithEngine> = {}) => {
    props = { ...props, ...next }; await act(async () => root.render(<TaskComposer {...props} />));
  };
  await render();
  const control = (prefix: string) => [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find(item => (item.getAttribute('aria-label') ?? item.textContent ?? '').startsWith(prefix))!;
  const click = async (prefix: string) => { await act(async () => control(prefix).click()); };
  const choose = async (kind: 'agent' | 'model', label: string) => {
    await click(`Selected ${kind}`);
    const row = [...host.querySelectorAll<HTMLButtonElement>('[role=option]')].find(item => item.textContent?.includes(label))!;
    await act(async () => row.click());
  };
  const draft = () => host.querySelector('textarea')!.value;
  const send = async () => { await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); };
  return { host, applied, change, ensure, submit, render, choose, control, draft, send,
    props: () => props };
}

test('bot model and agent choices update the same conversation before the next send, preserving the draft', async () => {
  const view = await mount();
  await view.choose('model', 'codex Other');
  expect(view.applied).toHaveBeenCalledWith('bot-1', { harnessId: 'codex', modelId: 'codex:other' });
  expect(view.host.textContent).not.toContain('New chat');
  expect(view.control('Selected model').textContent).toContain('codex Other');
  expect(view.draft()).toBe('Keep my draft');
  expect(view.host.textContent).toContain('Pasted text.txt');
  await view.choose('agent', 'PI');
  expect(view.applied).toHaveBeenLastCalledWith('bot-1', { harnessId: 'pi', modelId: null });
  expect(view.control('Selected agent').textContent).toContain('PI');
  expect(view.control('Selected model').textContent).toContain('Default model');
  const changes = view.applied.mock.calls.length;
  await view.choose('model', 'Default model');
  expect(view.applied).toHaveBeenCalledTimes(changes);
  await view.send();
  expect(view.ensure).toHaveBeenCalledTimes(1);
  expect(view.submit).toHaveBeenCalledWith(expect.any(String), expect.arrayContaining([expect.objectContaining({ text: 'Saved notes' })]),
    expect.any(String), expect.objectContaining({ binding: expect.objectContaining({ sessionId: 'bot-1', harnessId: 'pi', modelId: null }) }), null);
});

test('pending engine updates block sends and repeated choices without claiming an uncommitted model', async () => {
  const view = await mount();
  let finish!: () => void;
  view.change.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  await view.choose('model', 'codex Other');
  expect(view.control('Selected model').textContent).toContain('codex Default');
  expect(view.control('Selected model').disabled).toBe(true);
  await view.send();
  expect(view.ensure).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(view.control('Selected model').textContent).toContain('codex Other');
  expect(view.draft()).toBe('Keep my draft');
});

test('a failed engine change keeps the binding and attachments and lets the person retry the same choice', async () => {
  const view = await mount();
  view.change.mockRejectedValueOnce(new Error('This agent is unavailable. Try again.'));
  await view.choose('model', 'codex Other');
  expect(view.host.textContent).toContain("Couldn't change the bot's coding agent");
  expect(view.control('Selected model').textContent).toContain('codex Default');
  expect(view.draft()).toBe('Keep my draft');
  expect(view.host.textContent).toContain('Pasted text.txt');
  await view.choose('model', 'codex Other');
  expect(view.applied).toHaveBeenCalledTimes(2);
  expect(view.control('Selected model').textContent).toContain('codex Other');
});

test('late account results cannot change the current selection or show an old failure', async () => {
  const view = await mount();
  let fail!: (error: Error) => void;
  view.change.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
  await view.choose('model', 'codex Other');
  await view.render({ accountId: 'account-b' });
  await act(async () => fail(new Error('Old account failure')));
  expect(view.host.textContent).not.toContain('Old account failure');
  expect(view.control('Selected model').textContent).toContain('codex Default');
  expect(view.control('Selected model').disabled).toBe(false);
  expect(view.draft()).toBe('Keep my draft');
});

test('working bots cannot change engines and choosing the current agent is a no-op', async () => {
  const view = await mount();
  await view.choose('agent', 'CODEX');
  expect(view.applied).not.toHaveBeenCalled();
  await view.render({ activeTaskConversationState: 'working' });
  expect(view.control('Selected agent').disabled).toBe(true);
  expect(view.control('Selected model').disabled).toBe(true);
  expect(view.draft()).toBe('Keep my draft');
});

test('an explicit native-default binding is not overwritten by an earlier ready model', async () => {
  const view = await mount();
  const ready = await view.ensure('bot-scope', { conversationId: 'bot-1', harnessId: 'codex', modelId: 'codex:default' }, true);
  const snapshot = view.props().activeTaskSnapshot!;
  await view.render({ activeTaskReady: ready, activeTaskSnapshot: { ...snapshot,
    binding: { ...snapshot.binding, selectedModelId: null } } });
  expect(view.control('Selected model').textContent).toContain('Default model');
  await view.send();
  expect(view.ensure).toHaveBeenLastCalledWith('bot-scope', { conversationId: 'bot-1', harnessId: 'codex', modelId: null }, true);
});

test('a late engine success for another bot cannot claim its engine on the current bot', async () => {
  const view = await mount();
  let finish!: () => void;
  view.change.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  await view.choose('model', 'codex Other');
  const snapshot = view.props().activeTaskSnapshot!;
  await view.render({ activeTaskConversationId: 'bot-2', activeTaskSnapshot: { ...snapshot,
    binding: { ...snapshot.binding, id: 'bot-2', harnessId: 'pi', selectedModelId: 'pi:default' } } });
  await act(async () => finish());
  expect(view.control('Selected agent').textContent).toContain('PI');
  expect(view.control('Selected model').textContent).toContain('pi Default');
  expect(view.control('Selected model').disabled).toBe(false);
  expect(view.host.textContent).not.toContain('New chat');
});

test('legacy nonpersonal tasks keep the existing New chat and Keep this chat confirmation', async () => {
  const view = await mount();
  await view.render({ activeTaskPurpose: null });
  await view.choose('model', 'codex Other');
  expect(view.host.textContent).toContain('Start a new chat with codex Other?');
  expect(view.applied).not.toHaveBeenCalled();
  await act(async () => view.control('Keep this chat').click());
  expect(view.control('Selected model').textContent).toContain('codex Default');
  await view.choose('model', 'codex Other');
  await act(async () => view.control('New chat').click());
  expect(view.host.textContent).toContain('Next message starts a new chat');
  expect(view.applied).not.toHaveBeenCalled();
});

test('unknown task purposes cannot accidentally fork while their native identity is loading', async () => {
  const view = await mount();
  await view.render({ activeTaskPurpose: undefined });
  await view.choose('model', 'codex Other');
  expect(view.host.textContent).not.toContain('New chat');
  expect(view.host.textContent).toContain('still loading');
  expect(view.control('Selected model').textContent).toContain('codex Default');
  expect(view.applied).not.toHaveBeenCalled();
});
