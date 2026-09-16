import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn(), invokeHarness: vi.fn() }));

vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite, invokeHarness: mocks.invokeHarness }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview preserves plan/document unavailable actions and close/task responses', async () => {
  const plans = await import('../plans.js');
  const documents = await import('../documents.js');
  const tasks = await import('../tasks.js');

  await expect(plans.createPlanHarnessSession('plan_1', 'repository_1', 'codex')).rejects.toThrow(
    'Coding agents are unavailable in the browser preview.',
  );
  await expect(documents.sendDocumentHarnessText('thread_1', 'session_1', 'Hello')).rejects.toThrow(
    'Coding agents are unavailable in the browser preview.',
  );
  await expect(plans.closePlanHarnessSession('plan_1', 'session_1')).resolves.toEqual({
    op: 'acknowledged', sessionId: 'session_1',
  });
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

test('native plan, document, and task session actions preserve wire fields', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeHarness.mockResolvedValue({});
  const plans = await import('../plans.js');
  const documents = await import('../documents.js');
  const tasks = await import('../tasks.js');

  await plans.createPlanHarnessSession('plan_1', 'repository_1', 'codex');
  await plans.sendPlanHarnessText('plan_1', 'session_1', 'Hello');
  await plans.interruptPlanHarnessSession('plan_1', 'session_1');
  await plans.closePlanHarnessSession('plan_1', 'session_1');
  await documents.createDocumentHarnessSession('thread_1', 'codex');
  await documents.sendDocumentHarnessText('thread_1', 'session_1', 'Hello');
  await documents.closeDocumentHarnessSession('thread_1', 'session_1');
  await tasks.archiveTaskConversation('conversation_1');
  await tasks.loadTasks('cursor_1', 25);

  expect(mocks.invokeHarness.mock.calls).toEqual([
    ['plan_harness_session_create', {
      plan_id: 'plan_1', repository_id: 'repository_1', harness_id: 'codex', model_id: null,
    }],
    ['plan_harness_session_send', { plan_id: 'plan_1', session_id: 'session_1', text: 'Hello' }],
    ['plan_harness_session_interrupt', { plan_id: 'plan_1', session_id: 'session_1' }],
    ['plan_harness_session_close', { plan_id: 'plan_1', session_id: 'session_1' }],
    ['document_harness_session_create', { thread_id: 'thread_1', harness_id: 'codex', model_id: null }],
    ['document_harness_session_send', { thread_id: 'thread_1', session_id: 'session_1', text: 'Hello' }],
    ['document_harness_session_close', { thread_id: 'thread_1', session_id: 'session_1' }],
    ['archive_task_conversation', { conversation_id: 'conversation_1' }],
  ]);
  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['load_tasks', { cursor: 'cursor_1', limit: 25 }],
  ]);
});
