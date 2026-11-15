/**
 * The binding turns what the call does into messages for the desktop. With a chat they name it;
 * without one (the Tasks destination) they must not invent one, because the desktop decides.
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createLiveBinding, movesCallInPlace } from '../src/voice-input/liveBinding.js';
import type { VoiceInputToHost } from '../src/voice-input/protocol.js';
import { FakeEngine, pcm, startTask, switchboard, tick } from './support/liveHarness.js';

const open: Array<{ stop(): Promise<void> }> = [];
afterEach(async () => { for (const call of open.splice(0)) await call.stop(); });

async function callWith(conversationId: () => string | null) {
  const engine = new FakeEngine();
  const board = switchboard();
  const sent: VoiceInputToHost[] = [];
  const call = createLiveBinding({
    conversationId, voice: 'marin', substrate: engine, apiBaseUrl: 'http://api.test',
    accessToken: async () => 'token', send: (m) => sent.push(m), newId: () => 'sess_1',
    onSpeaking: () => undefined, onCall: () => undefined, onUnavailable: () => undefined,
    socketFactory: (url) => board.factory(url),
  });
  call.start();
  open.push(call);
  call.micOpened();
  await tick(30);
  const socket = board.sockets[0]!;
  startTask(socket, 'd1', 'open my notes');
  await tick(900);
  return { sent, board };
}

test('a call tied to a chat names that chat on its session and its request', async () => {
  const { sent } = await callWith(() => 'chat-1');
  const started = sent.find((m) => m.t === 'realtime_session_started');
  const request = sent.find((m) => m.t === 'realtime_transcript');
  assert.equal(started && 'conversation_id' in started ? started.conversation_id : undefined, 'chat-1');
  assert.equal(request && request.t === 'realtime_transcript' ? request.conversation_id : undefined, 'chat-1');
  assert.equal(started?.t === 'realtime_session_started' ? started.provider : undefined, 'google');
  assert.equal(started?.t === 'realtime_session_started' ? started.model : undefined, 'gemini-3.8-live');
});

test('a call tied to no chat names none, but still carries the request and its id', async () => {
  const { sent } = await callWith(() => null);
  const started = sent.find((m) => m.t === 'realtime_session_started')!;
  const request = sent.find((m) => m.t === 'realtime_transcript')!;
  assert.equal('conversation_id' in started, false, 'no invented conversation on the session');
  assert.equal('conversation_id' in request, false, 'no invented conversation on the request');
  assert.equal(request.t === 'realtime_transcript' ? request.delegation_id : undefined, 'd1');
  assert.equal(request.t === 'realtime_transcript' ? request.text : undefined, 'open my notes');
});

test('the chat is read when the call starts, so a call is recorded against where it began', async () => {
  let chat: string | null = 'first';
  const engine = new FakeEngine();
  const board = switchboard();
  const sent: VoiceInputToHost[] = [];
  const call = createLiveBinding({
    conversationId: () => chat, voice: 'marin', substrate: engine, apiBaseUrl: 'http://api.test',
    accessToken: async () => 'token', send: (m) => sent.push(m), newId: () => 'sess_1',
    onSpeaking: () => undefined, onCall: () => undefined, onUnavailable: () => undefined, socketFactory: (url) => board.factory(url),
  });
  call.start();
  open.push(call);
  call.micOpened();
  await tick(30);
  chat = 'second';
  const socket = board.sockets[0]!;
  startTask(socket, 'd1', 'open my notes');
  await tick(900);
  const started = sent.find((m) => m.t === 'realtime_session_started');
  const request = sent.find((m) => m.t === 'realtime_transcript');
  assert.equal(started && 'conversation_id' in started ? started.conversation_id : undefined, 'first');
  assert.equal(request && request.t === 'realtime_transcript' ? request.conversation_id : undefined, 'second', 'the request follows the chat on screen now');
});

test('the host is told when a call comes up and when it goes down, so the call stays visible between turns', async () => {
  const engine = new FakeEngine();
  const board = switchboard();
  const calls: boolean[] = [];
  const call = createLiveBinding({
    conversationId: () => null, voice: 'marin', substrate: engine, apiBaseUrl: 'http://api.test',
    accessToken: async () => 'token', send: () => undefined, newId: () => 'sess_1',
    onSpeaking: () => undefined, onCall: (up) => calls.push(up), onUnavailable: () => undefined,
    socketFactory: (url) => board.factory(url),
  });
  call.start();
  call.micOpened();
  await tick(30);
  assert.deepEqual(calls, [true]);
  await call.stop();
  assert.deepEqual(calls, [true, false]);
});

test('a failed old call finishing close cannot hide a replacement call', async () => {
  const engine = new FakeEngine();
  const board = switchboard();
  const calls: boolean[] = [];
  const sent: VoiceInputToHost[] = [];
  let nextId = 0;
  const call = createLiveBinding({
    conversationId: () => null, voice: 'marin', substrate: engine, apiBaseUrl: 'http://api.test',
    accessToken: async () => 'token', send: message => sent.push(message), newId: () => `session-${++nextId}`,
    onSpeaking: () => undefined, onCall: up => calls.push(up), onUnavailable: () => undefined,
    socketFactory: url => board.factory(url),
  });
  open.push(call); call.start(); call.micOpened(false);
  await tick(30);
  const old = board.sockets[0]!;
  old.send = () => undefined;
  old.bufferedAmount = 2 << 20;
  engine.mic(pcm(4000));
  call.micClosed(); call.micOpened(false);
  await tick(30);
  assert.deepEqual(calls, [true, true]);
  old.emit({ type: 'session.closed', usage: { seconds: 5 } });
  await tick(20);
  assert.deepEqual(calls, [true, true], 'old usage settlement must not mark the replacement call down');
  assert.ok(sent.some(message => message.t === 'realtime_session_ended' && message.realtime_session_id === 'session-1'));
  assert.ok(sent.some(message => message.t === 'realtime_usage' && message.realtime_session_id === 'session-1'), 'old usage is still recorded');
  await call.stop();
  assert.deepEqual(calls, [true, true, false]);
});

const settings = { conversationId: 'a', model: 'm', voice: 'marin', spokenReplies: true };

test('Gemini usage preserves the reported input PCM duration without inventing token counts', async () => {
  const engine = new FakeEngine();
  const board = switchboard();
  board.usageSeconds = 1.25;
  const sent: VoiceInputToHost[] = [];
  const call = createLiveBinding({
    conversationId: () => null, voice: 'Puck', substrate: engine, apiBaseUrl: 'http://api.test',
    accessToken: async () => 'token', send: message => sent.push(message), newId: () => 'usage-call',
    onSpeaking: () => undefined, onCall: () => undefined, onUnavailable: () => undefined,
    socketFactory: url => board.factory(url),
  });
  open.push(call); call.start(); call.micOpened(false);
  await tick(30);
  await call.stop();
  const usage = sent.find(message => message.t === 'realtime_usage');
  assert.equal(usage?.t, 'realtime_usage');
  if (usage?.t !== 'realtime_usage') return;
  assert.equal(usage.provider, 'google');
  assert.equal(usage.model, 'gemini-3.8-live');
  assert.equal(usage.audio_input_ms, 1_250);
  assert.equal(usage.total_tokens, 0);
  assert.equal(usage.audio_input_tokens, 0);
  assert.equal(usage.audio_output_tokens, 0);
});

test('Started echoes the native credential admission used by the actual dial', async () => {
  const engine = new FakeEngine();
  const board = switchboard();
  const sent: VoiceInputToHost[] = [];
  const call = createLiveBinding({
    conversationId: () => null, voice: 'marin', substrate: engine, apiBaseUrl: 'http://api.test',
    accessToken: async () => ({ token: 'account-a', generation: 42 }), send: (message) => sent.push(message),
    newId: () => 'sess_a', onSpeaking: () => undefined, onCall: () => undefined, onUnavailable: () => undefined,
    socketFactory: (url) => board.factory(url),
  });
  call.start();
  open.push(call);
  call.micOpened();
  await tick(20);
  const started = sent.find((message) => message.t === 'realtime_session_started');
  assert.equal(started?.t === 'realtime_session_started' ? started.auth_generation : undefined, 42);
});

test('a malformed final lesson reports its call identity through the actual binding', async () => {
  const engine = new FakeEngine();
  const board = switchboard();
  const sent: VoiceInputToHost[] = [];
  const call = createLiveBinding({
    conversationId: () => 'chat-1', voice: 'marin', substrate: engine, apiBaseUrl: 'http://api.test',
    accessToken: async () => 'token', send: (message) => sent.push(message), newId: () => 'sess_1',
    onSpeaking: () => undefined, onCall: () => undefined, onUnavailable: () => undefined,
    socketFactory: (url) => board.factory(url),
  });
  call.start();
  open.push(call);
  call.micOpened();
  await tick(30);
  const socket = board.sockets[0]!;
  const event = (value: Record<string, unknown>) => socket.emit({ type: 'response.event', delegation_id: 'd1', event: value });
  const item = { id: 'item-1', type: 'function_call', call_id: 'call-1', name: 'explain' };
  event({ type: 'response.output_item.added', item: { ...item, arguments: '' } });
  const step = { id: 'one', say: 'First.', anchor: { type: 'board' }, ops: [] };
  event({ type: 'response.function_call_arguments.delta', item_id: item.id, delta: `{"steps":[${JSON.stringify(step)}],` });
  assert.ok(sent.some((message) => message.t === 'lesson_step'));
  event({ type: 'response.output_item.done', item: { ...item, arguments: '{"steps":[', status: 'completed' } });
  await tick(20);
  assert.deepEqual(sent.filter((message) => message.t === 'lesson_aborted'), [
    { t: 'lesson_aborted', call_id: 'call-1' },
  ]);
});

test('only a move to another chat during a spoken call keeps the call up', () => {
  assert.equal(movesCallInPlace(true, settings, { ...settings, conversationId: 'b' }), true);
  assert.equal(movesCallInPlace(true, settings, { ...settings, conversationId: null }), true, 'to no chat, as a Task page does');
  assert.equal(movesCallInPlace(true, { ...settings, conversationId: null }, { ...settings, conversationId: 'b' }), true);
});

test('anything else about the call changing restarts it, and nothing is moved when no call is up', () => {
  const next = { ...settings, conversationId: 'b' };
  assert.equal(movesCallInPlace(false, settings, next), false, 'no call running');
  assert.equal(movesCallInPlace(true, null, next), false, 'first binding');
  assert.equal(movesCallInPlace(true, settings, settings), false, 'same chat is a restart request such as a retry');
  assert.equal(movesCallInPlace(true, settings, { ...next, voice: 'cedar' }), false);
  assert.equal(movesCallInPlace(true, settings, { ...next, model: 'other' }), false);
  assert.equal(movesCallInPlace(true, settings, { ...next, spokenReplies: false }), false, 'replies switched off');
  assert.equal(movesCallInPlace(true, { ...settings, spokenReplies: false }, next), false, 'replies switched on');
});

test('a spoken call sends the selected Gemini voice on its start frame and records it', async () => {
  const engine = new FakeEngine();
  const board = switchboard();
  const sent: VoiceInputToHost[] = [];
  const call = createLiveBinding({
    conversationId: () => 'chat-1', voice: 'Kore', substrate: engine, apiBaseUrl: 'http://api.test',
    accessToken: async () => 'token', send: (m) => sent.push(m), newId: () => 'sess_1',
    onSpeaking: () => undefined, onCall: () => undefined, onUnavailable: () => undefined,
    socketFactory: (url) => board.factory(url),
  });
  call.start();
  open.push(call);
  call.micOpened();
  await tick(30);
  const start = JSON.parse(board.sockets[0]!.sent.find((frame: string) => frame.includes('session.start'))!);
  assert.equal(start.session.audio.output.voice, 'Kore');
  assert.equal(start.session.model, 'gemini-3.8-live');
  const started = sent.find((m) => m.t === 'realtime_session_started');
  assert.equal(started?.t === 'realtime_session_started' ? started.voice : undefined, 'Kore');
});
