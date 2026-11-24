import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { useConsoleHomeFlows } from '../useConsoleHomeFlows.js';
import { GENERIC_FAILURE_MESSAGE } from '../../../../../platform/tauri/operations.js';

const ports = vi.hoisted(() => ({ createWorktree: vi.fn(), create: vi.fn(), send: vi.fn(), terminalSend: vi.fn() }));
vi.mock('../../../../../platform/tauri/projects/navigation.js', () => ({ recordRepositoryUserNavigation: vi.fn(async () => undefined) }));
vi.mock('../../../../../platform/tauri/projects/starts.js', () => ({ startCreateThreadWorktree: ports.createWorktree }));
vi.mock('../../../../../platform/tauri/harness/sessions.js', () => ({ createHarnessSession: ports.create, sendHarnessText: ports.send }));
vi.mock('../../../../../features/terminal/public.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../../features/terminal/public.js')>(),
  sendTerminalPrompt: ports.terminalSend,
}));

const thread = { id: 'selected-a', repositoryId: 'repo', worktreePath: '/a' };
const ready = { binding: { sessionId: 'new-session', harnessId: 'codex', modelId: 'model' } };
let cleanup = () => {};
afterEach(() => { cleanup(); vi.clearAllMocks(); });

async function setup(destination: Promise<unknown> = Promise.resolve(thread)) {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div'); const root = createRoot(host);
  let flow!: ReturnType<typeof useConsoleHomeFlows>;
  const input = {
    userId: 'account-a',
    navigationKey: JSON.stringify(['home', null]),
    feedback: { busy: false, setBusy: vi.fn(), setError: vi.fn() },
    home: { seedPendingComposerDraft: vi.fn() },
    navigation: { openThreadWorkspace: vi.fn(), resolveRepositoryWorktree: vi.fn<(repositoryId: string, title?: string, signal?: AbortSignal) => Promise<unknown>>(() => destination) },
    operations: { runOperation: vi.fn(async (operation: unknown) => operation) },
    readyByConversation: { current: {} }, tabs: { setCurrent: vi.fn() },
    terminal: { openTerminalAgentTab: vi.fn(), openFreshTerminalAgentTab: vi.fn(() => ({ threadId: thread.id, slotId: 'fresh' })) },
    workspace: { setValue: vi.fn() },
  };
  ports.createWorktree.mockResolvedValue({ id: 'unexpected-worktree' });
  ports.create.mockResolvedValue(ready); ports.send.mockResolvedValue({ op: 'acknowledged' });
  function Probe() { flow = useConsoleHomeFlows(input as never); return null; }
  await act(async () => root.render(<Probe />));
  cleanup = () => { act(() => root.unmount()); host.remove(); };
  return { get flow() { return flow; }, input, rerender: () => act(async () => root.render(<Probe />)) };
}

test('Home reuses the selected worktree, restores tabs and adds a fresh managed session', async () => {
  const { flow, input } = await setup();
  await act(async () => flow.startFreeFlow('repo', 'Fix audio', { harnessId: 'codex', modelId: 'model' }, [], 'Fix audio', 'Plan audio'));
  expect(ports.createWorktree).not.toHaveBeenCalled();
  expect(input.navigation.resolveRepositoryWorktree).toHaveBeenCalledWith('repo', 'Fix audio', expect.any(AbortSignal));
  expect(ports.create).toHaveBeenCalledWith('selected-a', 'codex', 'model', 'Plan audio', { requestId: expect.any(String) });
  expect(ports.send).toHaveBeenCalledWith('new-session', 'Fix audio', [], 'Fix audio', undefined, undefined, { requestId: expect.any(String) });
  expect(input.navigation.openThreadWorkspace).toHaveBeenCalledWith('selected-a', false, expect.objectContaining({ id: 'new-session' }));
});

test('cancelled worktree recovery keeps the captured request and starts no session', async () => {
  const { flow, input } = await setup(Promise.resolve(null));
  let result: unknown;
  await act(async () => { result = await flow.startFreeFlow('repo', 'Keep my draft', { harnessId: 'codex', modelId: null }); });
  expect(result).toBe(false);
  expect(ports.create).not.toHaveBeenCalled();
  expect(input.navigation.openThreadWorkspace).not.toHaveBeenCalled();
});

test('same-tick submissions cannot create two sessions while resolution is pending', async () => {
  let release!: (value: unknown) => void;
  const { flow } = await setup(new Promise((resolve) => { release = resolve; }));
  await act(async () => {
    const first = flow.startFreeFlow('repo', 'One send', { harnessId: 'codex', modelId: null });
    const second = flow.startFreeFlow('repo', 'One send', { harnessId: 'codex', modelId: null });
    release(thread); await Promise.all([first, second]);
  });
  expect(ports.create).toHaveBeenCalledOnce();
});

test('retrying a failed send retains its resolved destination and created session', async () => {
  const { flow, input } = await setup(); ports.send.mockRejectedValueOnce(new Error('Lost response'));
  await act(async () => { await flow.startFreeFlow('repo', 'Retry', { harnessId: 'codex', modelId: null }); });
  await act(async () => { await flow.startFreeFlow('repo', 'Retry', { harnessId: 'codex', modelId: null }); });
  expect(input.navigation.resolveRepositoryWorktree).toHaveBeenCalledOnce();
  expect(ports.create).toHaveBeenCalledOnce();
  expect(ports.send).toHaveBeenCalledTimes(2);
  expect(ports.send.mock.calls[0]).toEqual(ports.send.mock.calls[1]);
  expect(ports.send.mock.calls[0]?.[6]).toEqual(ports.create.mock.calls[0]?.[4]);
});

test('terminal Home requests restore the workspace and always add a fresh terminal', async () => {
  const { flow, input } = await setup();
  await act(async () => flow.startTerminalAgentFlow('repo', { id: 'terminal:codex', name: 'Codex', icon: 'c', acceptsLaunchPrompt: true }, 'Fix audio'));
  expect(ports.createWorktree).not.toHaveBeenCalled();
  expect(input.navigation.openThreadWorkspace).toHaveBeenCalledWith('selected-a', false);
  expect(input.terminal.openFreshTerminalAgentTab).toHaveBeenCalledWith(thread, expect.objectContaining({ id: 'terminal:codex' }), 'Fix audio');
  expect(input.terminal.openTerminalAgentTab).not.toHaveBeenCalled();
});

test('an unselected agent opens a new draft chat beside existing conversations', async () => {
  const { flow, input } = await setup();
  await act(async () => flow.startFreeFlow('repo', 'Draft', null));
  expect(input.tabs.setCurrent).toHaveBeenCalledOnce();
  const previous = { tabs: [{ id: 'old-chat', kind: 'chat', sessionId: 'old' }], activeId: 'old-chat' };
  const update = input.tabs.setCurrent.mock.calls[0]?.[0];
  if (!update) throw new Error('The new chat must be added to the workspace.');
  const next = update(previous);
  expect(next.tabs).toHaveLength(2);
  expect(next.tabs[0]).toBe(previous.tabs[0]);
  expect(next.tabs[1]).toMatchObject({ kind: 'chat', threadId: 'selected-a', sessionId: null });
  expect(next.activeId).toBe(next.tabs[1].id);
});

test('a lost create response retries the same immutable request instead of caching failure', async () => {
  const { flow, input } = await setup();
  ports.create.mockRejectedValueOnce(new Error('Lost create response')).mockResolvedValueOnce(ready);
  await act(async () => { await flow.startFreeFlow('repo', 'Recover', { harnessId: 'codex', modelId: null }); });
  await act(async () => { await flow.startFreeFlow('repo', 'Recover', { harnessId: 'codex', modelId: null }); });
  expect(ports.create).toHaveBeenCalledTimes(2);
  expect(ports.create.mock.calls[0]).toEqual(ports.create.mock.calls[1]);
  expect(ports.create.mock.calls[0]?.[4]).toEqual({ requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  expect(input.navigation.resolveRepositoryWorktree).toHaveBeenCalledOnce();
  expect(ports.send).toHaveBeenCalledOnce();
});

test('an old account pending resolver cannot spawn a chat or change the new account workspace', async () => {
  let release!: (value: unknown) => void;
  const state = await setup(new Promise(resolve => { release = resolve; }));
  let request!: Promise<boolean>;
  await act(async () => { request = state.flow.startFreeFlow('repo', 'Old draft', { harnessId: 'codex', modelId: null }); });
  state.input.userId = 'account-b'; await state.rerender();
  await act(async () => release(thread));
  await expect(request).resolves.toBe(false);
  expect(ports.create).not.toHaveBeenCalled(); expect(ports.send).not.toHaveBeenCalled();
  expect(state.input.workspace.setValue).not.toHaveBeenCalled();
  expect(state.input.navigation.openThreadWorkspace).not.toHaveBeenCalled();
});

test('a session created after account change is never sent the old draft or revealed', async () => {
  const state = await setup(); let release!: (value: unknown) => void; let request!: Promise<boolean>;
  ports.create.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  await act(async () => { request = state.flow.startFreeFlow('repo', 'Old draft', { harnessId: 'codex', modelId: null }); });
  state.input.userId = 'account-b'; await state.rerender();
  await act(async () => release(ready));
  await expect(request).resolves.toBe(false);
  expect(ports.send).not.toHaveBeenCalled();
  expect(state.input.navigation.openThreadWorkspace).not.toHaveBeenCalled();
  expect(state.input.home.seedPendingComposerDraft).not.toHaveBeenCalled();
});

test('leaving Home while its lookup is pending cancels the old navigation intent', async () => {
  let release!: (value: unknown) => void;
  const state = await setup(new Promise(resolve => { release = resolve; })); let request!: Promise<boolean>;
  await act(async () => { request = state.flow.startFreeFlow('repo', 'Keep draft', { harnessId: 'codex', modelId: null }); });
  const signal = state.input.navigation.resolveRepositoryWorktree.mock.calls[0]?.[2] as AbortSignal | undefined;
  expect(signal).toBeInstanceOf(AbortSignal);
  state.input.navigationKey = JSON.stringify(['settings', null]); await state.rerender();
  expect(signal?.aborted).toBe(true);
  await act(async () => release(thread));
  await expect(request).resolves.toBe(false);
  expect(ports.create).not.toHaveBeenCalled();
  expect(state.input.navigation.openThreadWorkspace).not.toHaveBeenCalled();
});

test('the intended terminal workspace switch does not cancel its accepted prompt', async () => {
  const state = await setup(); let release!: () => void; let request!: Promise<boolean>;
  ports.terminalSend.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
  await act(async () => { request = state.flow.startTerminalAgentFlow('repo', { id: 'terminal:codex', name: 'Codex', icon: 'c', acceptsLaunchPrompt: false }, 'Run'); });
  expect(state.input.navigation.openThreadWorkspace).toHaveBeenCalledWith('selected-a', false);
  state.input.navigationKey = JSON.stringify(['live', 'selected-a']); await state.rerender();
  await act(async () => { release(); });
  await expect(request).resolves.toBe(true);
});

test('uncertain delivery opens the existing chat for inspection while preserving the Home draft', async () => {
  const { flow, input } = await setup();
  ports.send.mockRejectedValueOnce({ code: 'send_delivery_unconfirmed', message: 'not shown', retryable: true });
  let accepted: unknown;
  await act(async () => { accepted = await flow.startFreeFlow('repo', 'Keep this draft', { harnessId: 'codex', modelId: null }); });
  expect(accepted).toBe(false);
  expect(input.navigation.openThreadWorkspace).toHaveBeenCalledWith('selected-a', false, expect.objectContaining({ id: 'new-session' }));
  expect(input.feedback.setError).toHaveBeenLastCalledWith('Your message is saved. Check this chat before sending it again.');
  expect(input.home.seedPendingComposerDraft).not.toHaveBeenCalled();
  expect(ports.send).toHaveBeenCalledOnce();
});

test('terminal delivery failure remains visible after its own accepted workspace switch', async () => {
  const state = await setup(); let reject!: (error: Error) => void; let request!: Promise<boolean>;
  ports.terminalSend.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
  await act(async () => { request = state.flow.startTerminalAgentFlow('repo', { id: 'terminal:codex', name: 'Codex', icon: 'c', acceptsLaunchPrompt: false }, 'Run'); });
  state.input.navigationKey = JSON.stringify(['live', 'selected-a']); await state.rerender();
  await act(async () => reject(new Error('Terminal could not receive this message.')));
  await expect(request).resolves.toBe(false);
  expect(state.input.feedback.setError).toHaveBeenLastCalledWith(GENERIC_FAILURE_MESSAGE);
});

test.each(['another-view', 'away-and-back', 'another-account'] as const)(
  'a terminal failure is suppressed after %s replaces its destination lifetime', async (change) => {
    const state = await setup(); let reject!: (error: Error) => void; let request!: Promise<boolean>;
    ports.terminalSend.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
    await act(async () => { request = state.flow.startTerminalAgentFlow('repo', { id: 'terminal:codex', name: 'Codex', icon: 'c', acceptsLaunchPrompt: false }, 'Run'); });
    state.input.navigationKey = JSON.stringify(['live', 'selected-a']); await state.rerender();
    if (change === 'another-account') state.input.userId = 'account-b';
    else state.input.navigationKey = JSON.stringify(['settings', 'selected-a']);
    await state.rerender();
    if (change === 'away-and-back') {
      state.input.navigationKey = JSON.stringify(['live', 'selected-a']); await state.rerender();
    }
    await act(async () => reject(new Error('Old terminal failure')));
    await expect(request).resolves.toBe(false);
    expect(state.input.feedback.setError).toHaveBeenCalledExactlyOnceWith(null);
  },
);

test('project Home applies the captured Swarm draft before sending and retains it on failed send', async () => {
  const { flow } = await setup(); const order: string[] = [];
  const swarm = { enabled: true, applyToSession: vi.fn(async () => { order.push('swarm'); }),
    onSessionAccepted: vi.fn() };
  ports.send.mockImplementationOnce(async () => { order.push('send'); throw new Error('Send failed'); });
  await act(async () => { await Reflect.apply(flow.startFreeFlow, null,
    ['repo', 'Split this task', { harnessId: 'codex', modelId: null }, [], 'Split this task', undefined, swarm]); });
  expect(order).toEqual(['swarm', 'send']);
  expect(swarm.applyToSession).toHaveBeenCalledWith('new-session');
  expect(swarm.onSessionAccepted).not.toHaveBeenCalled();
  await act(async () => { await Reflect.apply(flow.startFreeFlow, null,
    ['repo', 'Split this task', { harnessId: 'codex', modelId: null }, [], 'Split this task', undefined, swarm]); });
  expect(ports.create).toHaveBeenCalledOnce();
  expect(swarm.onSessionAccepted).toHaveBeenCalledWith('new-session');
});

test('project Home refuses to send until Swarm is saved, and a changed switch retries the same creation identity', async () => {
  const { flow } = await setup();
  const applyToSession = vi.fn().mockRejectedValueOnce(new Error('Save failed')).mockResolvedValue(undefined);
  const invoke = (enabled: boolean) => Reflect.apply(flow.startFreeFlow, null,
    ['repo', 'Same pending task', { harnessId: 'codex', modelId: null }, [], 'Same pending task', undefined, { enabled, applyToSession }]);
  await act(async () => { await invoke(true); });
  expect(ports.send).not.toHaveBeenCalled();
  await act(async () => { await invoke(false); });
  expect(ports.create).toHaveBeenCalledOnce();
  expect(applyToSession.mock.calls).toEqual([['new-session'], ['new-session']]);
  expect(ports.send).toHaveBeenCalledOnce();
  expect(ports.send.mock.calls[0]?.[6]).toEqual(ports.create.mock.calls[0]?.[4]);
});

test('Home types the prompt into a managed terminal that has no launch form', async () => {
  const { flow, input } = await setup();
  const agent = { id: 'terminal:managed:opencode', name: 'OpenCode', icon: 'opencode' };
  await act(async () => { await expect(flow.startTerminalAgentFlow('repo', agent, 'Keep this draft')).resolves.toBe(true); });
  expect(input.terminal.openFreshTerminalAgentTab).toHaveBeenCalledExactlyOnceWith(thread, agent);
  expect(ports.terminalSend).toHaveBeenCalledOnce();
  expect(ports.terminalSend.mock.calls[0]?.slice(2)).toEqual(['OpenCode', 'Keep this draft']);
  expect(input.feedback.setError).not.toHaveBeenCalledWith(expect.stringContaining('not sent'));
});
