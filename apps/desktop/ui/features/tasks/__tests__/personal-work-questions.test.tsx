import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { PersonalWorkGroup } from '../components/PersonalWorkGroup.js';

const ports = vi.hoisted(() => ({ messages: vi.fn(), answer: vi.fn(), stop: vi.fn(), preview: vi.fn(), scope: vi.fn(), refresh: vi.fn() }));
vi.mock('../../orchestration/runtime/useOrchestrationMessages.js', () => ({ useOrchestrationMessages: ports.messages }));
vi.mock('../../orchestration/api/messages.js', () => ({ orchestrationSendMessage: ports.answer }));
vi.mock('../../orchestration/public.js', async () => ({
  ...(await import('../../orchestration/components/AgentQuestions.js')),
  ...(await import('../../orchestration/runtime/useOpenQuestions.js')),
  orchestrationStopWorker: ports.stop,
  orchestrationStopPreview: ports.preview,
  orchestrationStopScope: ports.scope,
}));

const question = { messageId: 'native-question-17', runId: 'run', fromWorkerId: 'waiting', fromPath: '/exec/waiting',
  text: 'Which audience should this report address?', kind: 'question', promptKind: 'composer', resolvedAtMs: null };
const run = { runId: 'run', threadId: 'personal-thread', workers: [
  { id: 'parent', parentWorkerId: null, title: 'Exec', liveness: 'working' },
  { id: 'waiting', parentWorkerId: 'parent', title: 'Write report', liveness: 'needs_parent' },
  { id: 'other', parentWorkerId: 'parent', title: 'Check sources', liveness: 'working' },
] };
let cleanup = () => {};
afterEach(() => { cleanup(); vi.resetAllMocks(); });

async function setup(waitingLiveness = 'needs_parent', waitingId = 'waiting') {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  ports.messages.mockReturnValue({ messages: [question], refresh: ports.refresh });
  ports.answer.mockResolvedValue(undefined); ports.stop.mockResolvedValue(undefined);
  ports.preview.mockImplementation(async (workerId: string) => ({ workerId, treeVersion: 'tree-17' })); ports.scope.mockResolvedValue({ state: 'pending' });
  const chat = vi.fn();
  const workers = run.workers.map(worker => worker.id === 'waiting'
    ? { ...worker, id: waitingId, liveness: waitingLiveness, openQuestions: waitingLiveness === 'queued' ? 0 : 1 } : worker);
  const render = (wakesPausedAtMs?: number | null) => act(async () => root.render(<><button onClick={chat}>Keep chatting</button><PersonalWorkGroup run={{ ...run, workers, wakesPausedAtMs } as never} /></>));
  await render(); cleanup = () => { act(() => root.unmount()); host.remove(); };
  const button = (label: string) => {
    const found = [...host.querySelectorAll('button')].find(item => item.textContent === label || item.getAttribute('aria-label') === label);
    if (!found) throw new Error(`Missing button: ${label}`); return found;
  };
  return { host, button, chat, render };
}

test('a waiting worker owns its question while unrelated chat and work stay available', async () => {
  const { host, button, chat } = await setup();
  const questions = host.querySelector('[aria-label="Questions"]');
  expect(questions?.textContent).toContain(question.text);
  expect(questions?.parentElement?.textContent).toContain('Write report');
  expect(questions?.parentElement?.textContent).not.toContain('Check sources');
  await act(async () => button('Keep chatting').click());
  expect(chat).toHaveBeenCalledOnce(); expect(button('Stop Check sources').disabled).toBe(false);
  expect(ports.messages).toHaveBeenCalledWith('run', 'personal-thread', { workerId: null, questionsOnly: true });
});

test('answer failure preserves the typed answer and retry keeps the native question identity', async () => {
  const state = await setup(); ports.answer.mockRejectedValueOnce(new Error('Could not save the answer'));
  await act(async () => state.button('Answer').click());
  const input = state.host.querySelector<HTMLInputElement>('input[aria-label="Your answer"]');
  if (!input) throw new Error('Missing answer field');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'New customers');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const submit = () => act(async () => input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await submit();
  expect(state.host.querySelector('[role="alert"]')?.textContent).toContain('Not sent. Try again.');
  expect(input.value).toBe('New customers'); expect(state.button('Stop Check sources').disabled).toBe(false);
  await submit();
  expect(ports.answer).toHaveBeenCalledTimes(2);
  expect(ports.answer.mock.calls[0]).toEqual(ports.answer.mock.calls[1]);
  expect(ports.answer).toHaveBeenLastCalledWith({ runId: 'run', to: '/exec/waiting', kind: 'answer', text: 'New customers',
    reMessageId: 'native-question-17', idempotencyKey: 'answer-native-question-17' });
  expect(state.host.querySelector('[role="alert"]')).toBeNull(); expect(ports.refresh).toHaveBeenCalledOnce();
  ports.messages.mockReturnValue({ messages: [{ ...question, resolvedAtMs: 123 }], refresh: ports.refresh });
  await state.render(); expect(state.host.querySelector('[aria-label="Questions"]')).toBeNull();
});

test('stopping one waiting worker leaves its sibling controls and chat available', async () => {
  const state = await setup();
  await act(async () => state.button('Stop Write report').click());
  expect(ports.preview).toHaveBeenCalledExactlyOnceWith('waiting');
  expect(ports.scope).toHaveBeenCalledExactlyOnceWith('waiting', 'tree-17');
  expect(ports.stop).not.toHaveBeenCalled();
  expect(state.button('Stop Check sources').disabled).toBe(false);
  await act(async () => state.button('Keep chatting').click()); expect(state.chat).toHaveBeenCalledOnce();
  expect(ports.answer).not.toHaveBeenCalled();
});

test('a paused native wake budget explains how to resume and clears after a human reset', async () => {
  const state = await setup();
  await state.render(123);
  expect(state.host.querySelector('[aria-label="Work updates"]')?.textContent).toBe('Work updates are paused. Send a message to continue.');
  expect(state.button('Stop Check sources').disabled).toBe(false);
  await state.render(null);
  expect(state.host.querySelector('[aria-label="Work updates"]')).toBeNull();
});

test('a worker remains stoppable after its provider turn ends on an unanswered question', async () => {
  const state = await setup('ready');
  expect(state.host.textContent).toContain('Needs your answer');
  await act(async () => state.button('Stop Write report').click());
  expect(ports.preview).toHaveBeenCalledExactlyOnceWith('waiting');
  expect(ports.scope).toHaveBeenCalledExactlyOnceWith('waiting', 'tree-17');
  expect(ports.stop).not.toHaveBeenCalled();
});

test('stop admission failure keeps other work available and retry uses a fresh native tree version', async () => {
  const state = await setup();
  ports.scope.mockRejectedValueOnce(new Error('Tree changed'));
  await act(async () => state.button('Stop Write report').click());
  expect(state.host.querySelector('[role="alert"]')?.textContent).toBe('Could not stop this work. Try again.');
  expect(state.button('Stop Check sources').disabled).toBe(false);
  ports.preview.mockResolvedValueOnce({ workerId: 'waiting', treeVersion: 'tree-18' });
  await act(async () => state.button('Stop Write report').click());
  expect(ports.scope.mock.calls).toEqual([['waiting', 'tree-17'], ['waiting', 'tree-18']]);
  expect(state.host.querySelector('[role="alert"]')).toBeNull();
  expect(ports.stop).not.toHaveBeenCalled(); expect(ports.answer).not.toHaveBeenCalled();
});

test('a failed stop preview sends no stop request and does not block the chat', async () => {
  const state = await setup(); ports.preview.mockRejectedValueOnce(new Error('Unavailable'));
  await act(async () => state.button('Stop Write report').click());
  expect(ports.scope).not.toHaveBeenCalled(); expect(ports.stop).not.toHaveBeenCalled();
  expect(state.host.querySelector('[role="alert"]')?.textContent).toContain('Try again.');
  await act(async () => state.button('Keep chatting').click()); expect(state.chat).toHaveBeenCalledOnce();
});

test('stop uses the native preview identity when queued work has just started', async () => {
  const state = await setup('queued', 'queued_w_same');
  ports.preview.mockResolvedValueOnce({ workerId: 'w_same', treeVersion: 'promoted-tree' });
  await act(async () => state.button('Stop Write report').click());
  expect(ports.preview).toHaveBeenCalledExactlyOnceWith('queued_w_same');
  expect(ports.scope).toHaveBeenCalledExactlyOnceWith('w_same', 'promoted-tree');
});
