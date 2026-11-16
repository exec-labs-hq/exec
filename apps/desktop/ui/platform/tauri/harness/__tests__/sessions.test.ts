import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeHarness: vi.fn() }));

vi.mock('../../client.js', () => ({ invokeHarness: mocks.invokeHarness }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview preserves unavailable actions and the acknowledged close result', async () => {
  const api = await import('../sessions.js');

  await expect(api.createHarnessSession('thread_1', 'codex')).rejects.toThrow(
    'Coding agents are unavailable in the browser preview.',
  );
  await expect(api.sendHarnessText('conversation_1', 'Hello')).rejects.toThrow(
    'Coding agents are unavailable in the browser preview.',
  );
  await expect(api.steerHarnessSession('conversation_1', 'Hello')).rejects.toThrow(
    'Coding agents are unavailable in the browser preview.',
  );
  await expect(api.closeHarnessSession('conversation_1')).resolves.toEqual({ op: 'acknowledged' });
  await expect(api.respondToHarnessRequest('conversation_1', 'request_1', {})).rejects.toThrow(
    'Coding agents are unavailable in the browser preview.',
  );
  expect(mocks.invokeHarness).not.toHaveBeenCalled();
});

test('native session lifecycle preserves attachment and command payloads', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeHarness.mockResolvedValue({ op: 'acknowledged' });
  const api = await import('../sessions.js');
  const attachments = [{ text: 'long pasted content' }];
  const response = { choice: 'allow' };

  await api.createHarnessSession('thread_1', 'codex', null, 'Add OAuth device flow.');
  await api.createHarnessSession('thread_2', 'pi');
  await api.resumeHarnessSession('conversation_1');
  await api.sendHarnessText('conversation_1', 'Hello', attachments, 'Shown', 'ticket_1', 'high');
  await api.interruptHarnessSession('conversation_1');
  await api.steerHarnessSession('conversation_1', 'Focus on login.');
  await api.closeHarnessSession('conversation_1');
  await api.invokeHarnessCommand('conversation_1', 'command_1', '/status');
  await api.respondToHarnessRequest('conversation_1', 'request_1', response);

  expect(mocks.invokeHarness.mock.calls).toEqual([
    ['harness_session_create', {
      thread_id: 'thread_1',
      harness_id: 'codex',
      model_id: null,
      planning_intent: 'Add OAuth device flow.',
    }],
    ['harness_session_create', {
      thread_id: 'thread_2',
      harness_id: 'pi',
      model_id: null,
    }],
    ['harness_session_resume', { conversation_id: 'conversation_1' }],
    ['harness_session_send', {
      conversation_id: 'conversation_1',
      text: 'Hello',
      pasted_text_attachments: attachments,
      display_text: 'Shown',
      continuation_ticket: 'ticket_1',
      effort: 'high',
    }],
    ['harness_session_interrupt', { conversation_id: 'conversation_1' }],
    ['harness_session_steer', { conversation_id: 'conversation_1', text: 'Focus on login.' }],
    ['harness_session_close', { conversation_id: 'conversation_1' }],
    ['harness_session_invoke_command', {
      conversation_id: 'conversation_1', command_id: 'command_1', command_slash: '/status', argument_text: null,
    }],
    ['harness_session_respond', {
      conversation_id: 'conversation_1', native_request_id: 'request_1', response,
    }],
  ]);
});

test('personal session creation sends an explicit purpose and stable retry identity', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeHarness.mockResolvedValue({ op: 'acknowledged' });
  const api = await import('../sessions.js');
  const options = { purpose: 'personal' as const, requestId: 'ad735498-c874-45fe-bb85-8887866342e7' };
  await api.createHarnessSession('legacy-scope', 'pi', null, undefined, options);
  await api.createHarnessSession('legacy-scope', 'pi', null, undefined, options);
  expect(mocks.invokeHarness.mock.calls).toEqual(Array.from({ length: 2 }, () => [
    'harness_session_create', {
      thread_id: 'legacy-scope', harness_id: 'pi', model_id: null,
      purpose: 'personal', request_id: options.requestId,
    },
  ]));
});

test('an ordinary project creation carries its stable retry identity without personal purpose', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeHarness.mockResolvedValue({ op: 'acknowledged' });
  const api = await import('../sessions.js');
  const requestId = 'ad735498-c874-45fe-bb85-8887866342e7';
  await api.createHarnessSession('project', 'codex', null, 'Plan OAuth', { requestId });
  expect(mocks.invokeHarness).toHaveBeenCalledWith('harness_session_create', {
    thread_id: 'project', harness_id: 'codex', model_id: null,
    planning_intent: 'Plan OAuth', request_id: requestId,
  });
});

test('a request-aware Home send carries one stable identity without changing ordinary sends', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeHarness.mockResolvedValue({ op: 'acknowledged' });
  const api = await import('../sessions.js');
  const requestId = 'ad735498-c874-45fe-bb85-8887866342e7';
  await api.sendHarnessText('chat', 'Fix audio', [], 'Fix audio', undefined, undefined, { requestId });
  expect(mocks.invokeHarness).toHaveBeenCalledWith('harness_session_send', {
    conversation_id: 'chat', text: 'Fix audio', pasted_text_attachments: [], display_text: 'Fix audio',
    continuation_ticket: undefined, effort: null, request_id: requestId,
  });
});
