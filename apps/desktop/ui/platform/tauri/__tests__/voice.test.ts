import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invokeFinite: vi.fn(),
}));

vi.mock('../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('browser preview retains every Voice action label and payload', async () => {
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const voice = await import('../voice.js');

  await voice.wake('hands_free');
  await voice.send();
  await voice.cancel();
  await voice.lockHandsfree();
  await voice.endSession();
  await voice.snooze(30);
  await voice.openExecConsole('voice');
  await voice.expandSession('session_1');
  await voice.collapseToPill();
  await voice.bindVoiceConversation('conversation_1');
  await voice.unbindVoiceConversation('conversation_1');
  await voice.releaseVoiceInput();
  await voice.setVoiceMuted(true);
  await voice.retryVoice();

  expect(debug.mock.calls).toEqual([
    ['[ui-dev] command skipped in browser preview', { command: 'wake' }],
    ['[ui-dev] command skipped in browser preview', { command: 'send' }],
    ['[ui-dev] command skipped in browser preview', { command: 'cancel' }],
    ['[ui-dev] command skipped in browser preview', { command: 'lock_handsfree' }],
    ['[ui-dev] command skipped in browser preview', { command: 'end_session' }],
    ['[ui-dev] command skipped in browser preview', { command: 'snooze' }],
    ['[ui-dev] command skipped in browser preview', { command: 'open_exec_console' }],
    ['[ui-dev] command skipped in browser preview', { command: 'expand_session' }],
    ['[ui-dev] command skipped in browser preview', { command: 'collapse_to_pill' }],
    ['[ui-dev] command skipped in browser preview', { command: 'bind_voice_conversation' }],
    ['[ui-dev] command skipped in browser preview', { command: 'unbind_voice_conversation' }],
    ['[ui-dev] command skipped in browser preview', { command: 'release_voice_input' }],
    ['[ui-dev] command skipped in browser preview', { command: 'set_voice_muted' }],
    ['[ui-dev] command skipped in browser preview', { command: 'retry_voice' }],
  ]);
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native Voice actions retain finite command payloads and accept coalescing', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue('coalesced');
  const voice = await import('../voice.js');

  await voice.wake('push_to_talk');
  await voice.send();
  await voice.cancel();
  await voice.lockHandsfree();
  await voice.endSession();
  await voice.snooze(30);
  await voice.openExecConsole('voice');
  await voice.expandSession('session_1');
  await voice.collapseToPill();
  await voice.bindVoiceConversation('conversation_1');
  await voice.unbindVoiceConversation('conversation_1');
  await voice.releaseVoiceInput();
  await voice.setVoiceMuted(true);
  await voice.retryVoice();

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['wake', { mode: 'push_to_talk' }],
    ['send', undefined],
    ['cancel', undefined],
    ['lock_handsfree', undefined],
    ['end_session', undefined],
    ['snooze', { mins: 30 }],
    ['open_exec_console', { page: 'voice' }],
    ['expand_session', { session_id: 'session_1' }],
    ['collapse_to_pill'],
    ['bind_voice_conversation', { conversation_id: 'conversation_1' }],
    ['unbind_voice_conversation', { conversation_id: 'conversation_1' }],
    ['release_voice_input', undefined],
    ['set_voice_muted', { muted: true }],
    ['retry_voice', undefined],
  ]);
});

test('an explicit Voice refusal retains the existing error behavior', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue('rejected');
  const { wake } = await import('../voice.js');

  await expect(wake('hands_free')).rejects.toThrow('Exec couldn’t complete that action. Try again.');
});

test('a call can be bound to no chat, and the project voice agent commands carry their arguments', async () => {
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const voice = await import('../voice.js');
  await voice.bindVoiceConversation(null);
  expect(debug.mock.calls).toEqual([['[ui-dev] command skipped in browser preview', { command: 'bind_voice_conversation' }]]);

  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true });
  vi.resetModules();
  const agent = await import('../voice-project-agent.js');
  mocks.invokeFinite.mockResolvedValue(null);
  await agent.voiceProjectAgentGet('r1');
  await agent.voiceProjectAgentSet('r1', 'codex', null);
  await agent.voiceProjectAgentClear('r1');
  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['voice_project_agent_get', { repository_id: 'r1' }],
    ['voice_project_agent_set', { repository_id: 'r1', harness_id: 'codex', model_id: null }],
    ['voice_project_agent_clear', { repository_id: 'r1' }],
  ]);
});
