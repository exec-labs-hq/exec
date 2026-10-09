import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn(), invokeHarness: vi.fn() }));

vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite, invokeHarness: mocks.invokeHarness }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview preserves document unavailable actions and close/task responses', async () => {
  const documents = await import('../documents.js');
  const tasks = await import('../tasks.js');

  await expect(documents.sendDocumentHarnessText('thread_1', 'session_1', 'Hello')).rejects.toThrow(
    'Coding agents are unavailable in the browser preview.',
  );
  await expect(documents.closeDocumentHarnessSession('thread_1', 'session_1')).resolves.toEqual({
    op: 'acknowledged', sessionId: 'session_1',
  });
  await expect(tasks.archiveTaskConversation('conversation_1')).resolves.toEqual({ conversationId: 'conversation_1' });
  await expect(tasks.loadTasks()).resolves.toEqual({
    scopeId: 'browser-task-scope', tasks: [], nextCursor: null,
  });
  expect(mocks.invokeHarness).not.toHaveBeenCalled();
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native document and task session actions preserve wire fields', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeHarness.mockResolvedValue({});
  const documents = await import('../documents.js');
  const tasks = await import('../tasks.js');

  await documents.createDocumentHarnessSession('thread_1', 'codex');
  await documents.sendDocumentHarnessText('thread_1', 'session_1', 'Hello');
  await documents.respondDocumentHarnessRequest('thread_1', 'session_1', 'request_1', { answer: 'Yes' });
  await documents.closeDocumentHarnessSession('thread_1', 'session_1');
  await tasks.archiveTaskConversation('conversation_1');
  await tasks.loadTasks('cursor_1', 25);

  expect(mocks.invokeHarness.mock.calls).toEqual([
    ['document_harness_session_create', { thread_id: 'thread_1', harness_id: 'codex', model_id: null }],
    ['document_harness_session_send', { thread_id: 'thread_1', session_id: 'session_1', text: 'Hello', effort: null }],
    ['document_harness_session_respond', { thread_id: 'thread_1', session_id: 'session_1', native_request_id: 'request_1', response: { answer: 'Yes' } }],
    ['document_harness_session_close', { thread_id: 'thread_1', session_id: 'session_1' }],
    ['archive_task_conversation', { conversation_id: 'conversation_1' }],
  ]);
  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['load_tasks', { cursor: 'cursor_1', limit: 25 }],
  ]);
});
