import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { chatView, mountChat, personalRun, piDelegate, ports, worker } from './personal-chat-fixture.js';

vi.mock('../../conversations/transcript/public.js', async () => (await import('./personal-chat-mocks.js')).transcriptMock());
vi.mock('../../orchestration/public.js', async () => (await import('./personal-chat-mocks.js')).orchestrationMock());
vi.mock('../../orchestration/runtime/useOrchestrationMessages.js', () => ({ useOrchestrationMessages: (...args: unknown[]) => ports.messages(...args) }));
vi.mock('../../orchestration/api/messages.js', () => ({ orchestrationSendMessage: (...args: unknown[]) => ports.answer(...args) }));

const question = { messageId: 'native-question-17', runId: 'run', fromWorkerId: 'waiting', fromPath: '/exec/waiting',
  text: 'Which audience should this report address?', kind: 'question', promptKind: 'composer', resolvedAtMs: null };
let cleanup = async () => {};
afterEach(async () => { await cleanup(); vi.clearAllMocks(); });
beforeEach(() => {
  ports.messages.mockReturnValue({ messages: [question], refresh: ports.refreshQuestions });
  ports.answer.mockResolvedValue(undefined);
  ports.preview.mockImplementation(async (workerId: string) => ({ workerId, treeVersion: 'tree-17', activeDescendantCount: 0 }));
  ports.scope.mockResolvedValue({ state: 'pending' });
});

async function setup(waiting = {}, extra: Record<string, unknown> = {}, mountExtra = {}) {
  const run = personalRun([worker('waiting', 'root', { title: 'Write report', liveness: 'needs_parent', openQuestions: 1, ...waiting }),
    worker('other', 'root', { title: 'Check sources' })], extra);
  ports.run.mockReturnValue(run);
  ports.view.mockReturnValue(chatView([piDelegate('call', 1, ['waiting', 'other'])]));
  const chat = vi.fn();
  const mounted = await mountChat(mountExtra);
  cleanup = mounted.unmount;
  return { ...mounted, chat, run };
}

test('a waiting worker owns its question while unrelated work stays available', async () => {
  const { host, button } = await setup();
  const questions = host.querySelector('[aria-label="Questions"]');
  expect(questions?.textContent).toContain(question.text);
  expect(questions?.parentElement?.textContent).toContain('Write report');
  expect(questions?.parentElement?.textContent).not.toContain('Check sources');
  expect(button('Stop Check sources').disabled).toBe(false);
  expect(ports.messages).toHaveBeenCalledWith('run', 'thread', { workerId: null, questionsOnly: true });
});

test('answer failure preserves the typed answer and retry keeps the native question identity', async () => {
  const state = await setup();
  ports.answer.mockRejectedValueOnce(new Error('Could not save the answer'));
  await act(async () => state.button('Answer').click());
  const input = state.host.querySelector<HTMLInputElement>('input[aria-label="Your answer"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'New customers');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const submit = () => act(async () => input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await submit();
  expect(state.host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast] [role="alert"]')?.textContent).toContain('Not sent. Try again.');
  expect(input.value).toBe('New customers');
  await submit();
  expect(ports.answer.mock.calls[0]).toEqual(ports.answer.mock.calls[1]);
  expect(ports.answer).toHaveBeenLastCalledWith({ runId: 'run', to: '/exec/waiting', kind: 'answer', text: 'New customers',
    reMessageId: 'native-question-17', idempotencyKey: 'answer-native-question-17' });
  expect(ports.refreshQuestions).toHaveBeenCalledOnce();
  ports.messages.mockReturnValue({ messages: [{ ...question, resolvedAtMs: 123 }], refresh: ports.refreshQuestions });
  await state.render();
  expect(state.host.querySelector('[aria-label="Questions"]')).toBeNull();
});

test('a permission question offers only Approve and Deny, and the first answer is the only one sent', async () => {
  ports.messages.mockReturnValue({ messages: [{ ...question, promptKind: 'permission' }], refresh: ports.refreshQuestions });
  const state = await setup();
  await act(async () => { state.button('Approve').click(); state.button('Approve').click(); });
  expect(ports.answer).toHaveBeenCalledTimes(1);
  expect(ports.answer).toHaveBeenCalledWith(expect.objectContaining({ text: 'y', idempotencyKey: 'answer-native-question-17' }));
});

test('stopping one worker previews its canonical id and leaves siblings available', async () => {
  const state = await setup();
  await act(async () => state.button('Stop Write report').click());
  expect(ports.preview).toHaveBeenCalledExactlyOnceWith('waiting');
  expect(ports.scope).toHaveBeenCalledExactlyOnceWith('waiting', 'tree-17');
  expect(state.button('Stop Check sources').disabled).toBe(false);
  expect(ports.answer).not.toHaveBeenCalled();
  expect(ports.refreshRuns).toHaveBeenCalled();
});

test('stop admission failure keeps work available and the retry takes a fresh native tree version', async () => {
  const state = await setup();
  ports.scope.mockRejectedValueOnce(new Error('Unavailable'));
  await act(async () => state.button('Stop Write report').click());
  expect(state.host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast] [role="alert"]')?.textContent).toContain('Could not stop this work. Try again.');
  expect(state.button('Stop Check sources').disabled).toBe(false);
  ports.preview.mockResolvedValueOnce({ workerId: 'waiting', treeVersion: 'tree-18', activeDescendantCount: 0 });
  await act(async () => state.button('Stop Write report').click());
  expect(ports.scope.mock.calls).toEqual([['waiting', 'tree-17'], ['waiting', 'tree-18']]);
  expect(state.host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast]')).toBeNull();
});

test('a stale tree version refreshes the preview once and stops with the fresh version', async () => {
  const state = await setup();
  ports.scope.mockRejectedValueOnce({ code: 'stop_operation_stale' });
  ports.preview.mockResolvedValueOnce({ workerId: 'waiting', treeVersion: 'tree-17', activeDescendantCount: 0 })
    .mockResolvedValueOnce({ workerId: 'waiting', treeVersion: 'tree-19', activeDescendantCount: 0 });
  await act(async () => state.button('Stop Write report').click());
  expect(ports.scope.mock.calls).toEqual([['waiting', 'tree-17'], ['waiting', 'tree-19']]);
  expect(state.host.querySelector('[role="alert"]')).toBeNull();
});

test('stopping work that also ends other work asks first through the shared dialog', async () => {
  const state = await setup();
  ports.preview.mockResolvedValueOnce({ workerId: 'waiting', treeVersion: 'tree-20', activeDescendantCount: 2, targetKind: 'sub_orchestrator', activeTargetCount: 3 });
  await act(async () => state.button('Stop Write report').click());
  expect(ports.scope).not.toHaveBeenCalled();
  const dialog = document.body.textContent ?? '';
  expect(dialog).toContain('Stop this work?');
  expect(dialog).toContain('2 related items of work will stop too.');
  expect(dialog).not.toMatch(/worker|orchestrator|agent|branch/iu);
  await act(async () => state.button('Stop all related work').click());
  expect(ports.scope).toHaveBeenCalledExactlyOnceWith('waiting', 'tree-20');
});

test('a failed stop preview sends no stop request and does not block other controls', async () => {
  const state = await setup();
  ports.preview.mockRejectedValueOnce(new Error('Unavailable'));
  await act(async () => state.button('Stop Write report').click());
  expect(ports.scope).not.toHaveBeenCalled();
  expect(state.host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast] [role="alert"]')?.textContent).toContain('Try again.');
  expect(state.button('Stop Check sources').disabled).toBe(false);
});

test('a worker remains stoppable after its provider turn ends on an unanswered question', async () => {
  const state = await setup({ liveness: 'ready' });
  expect(state.host.textContent).toContain('Needs your answer');
  await act(async () => state.button('Stop Write report').click());
  expect(ports.scope).toHaveBeenCalledExactlyOnceWith('waiting', 'tree-17');
});

test('stop uses the native preview identity when queued work has just started', async () => {
  ports.run.mockReturnValue(personalRun([worker('queued_w_same', 'root', { title: 'Write report', liveness: 'queued' })]));
  ports.view.mockReturnValue(chatView([piDelegate('call', 1, ['w_same'])]));
  const state = await mountChat(); cleanup = state.unmount;
  ports.preview.mockResolvedValueOnce({ workerId: 'w_same', treeVersion: 'promoted-tree', activeDescendantCount: 0 });
  await act(async () => state.button('Stop Write report').click());
  expect(ports.preview).toHaveBeenCalledExactlyOnceWith('queued_w_same');
  expect(ports.scope).toHaveBeenCalledExactlyOnceWith('w_same', 'promoted-tree');
});

test('a paused native wake budget explains how to resume and clears after a human reset', async () => {
  const state = await setup({}, { wakesPausedAtMs: 123 });
  expect(state.host.querySelector('[aria-label="Work updates"]')?.textContent).toBe('Work updates are paused. Send a message to continue.');
  ports.run.mockReturnValue({ ...state.run, wakesPausedAtMs: null });
  await state.render();
  expect(state.host.querySelector('[aria-label="Work updates"]')).toBeNull();
});

test('more than four rows collapse to a summary that keeps anything waiting on the person visible', async () => {
  const many = Array.from({ length: 5 }, (_, i) => worker(`w${i}`, 'root', { title: `Job ${i}`, liveness: i === 4 ? 'needs_parent' : 'working', openQuestions: i === 4 ? 1 : 0 }));
  ports.run.mockReturnValue(personalRun(many));
  ports.view.mockReturnValue(chatView([piDelegate('call', 1, many.map((w) => w.id))]));
  ports.messages.mockReturnValue({ messages: [], refresh: ports.refreshQuestions });
  const state = await mountChat(); cleanup = state.unmount;
  const toggle = state.host.querySelector('button[aria-expanded]')!;
  expect(toggle.textContent).toContain('1 needs you, 4 working');
  expect(state.host.textContent).toContain('Job 4');
  expect(state.host.textContent).not.toContain('Job 0');
  await act(async () => (toggle as HTMLButtonElement).click());
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(state.host.textContent).toContain('Job 0');
});

test('Steer and Try again only fill the normal composer and never send or reuse a key', async () => {
  const onCompose = vi.fn();
  const state = await setup({ liveness: 'working', openQuestions: 0, title: 'Write\nreport' }, {}, { onCompose });
  await act(async () => state.button('Steer Write\nreport').click());
  expect(onCompose).toHaveBeenLastCalledWith('About Write report: ');
  ports.run.mockReturnValue({ ...state.run, workers: state.run.workers.map((w: { id: string }) => w.id === 'waiting' ? { ...w, liveness: 'failed', failureCode: 'rate_limited' } : w) });
  await state.render();
  expect(state.host.textContent).toContain('This agent reached its usage limit for now.');
  await act(async () => state.button('Try again Write\nreport').click());
  expect(onCompose).toHaveBeenLastCalledWith('Try again: Write report');
  expect(ports.answer).not.toHaveBeenCalled(); expect(ports.scope).not.toHaveBeenCalled();
  expect(ports.respond).not.toHaveBeenCalled();
});
