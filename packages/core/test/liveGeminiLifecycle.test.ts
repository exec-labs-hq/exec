import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLiveEvent, type LiveEvent } from '../src/voice/live/protocol.js';
import { ToolCalls, type ToolInvocation } from '../src/voice/live/ToolCalls.js';
import { LiveSession } from '../src/voice/live/LiveSession.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';
import { pcm, setup, tick } from './support/liveHarness.js';

const cancelled = (callIds: string[]) => ({ type: 'tool_cancelled', callIds }) as LiveEvent;
const done = (callId: string, delegationId = 'batch'): Extract<LiveEvent, { type: 'tool_call' }> => ({
  type: 'tool_call', callId, itemId: callId, name: 'list_options', arguments: '{}', delegationId,
});
const ended = (delegationId = 'batch'): LiveEvent => ({ type: 'delegate_ended', delegationId, status: 'completed' });
const audio = (level: number) => ({ type: 'session.output_audio.delta', delta: pcm(level).toString('base64') });

test('normalizes interruption and validates bounded cancellation identities', () => {
  assert.deepEqual(parseLiveEvent('{"type":"session.interrupted"}'), { type: 'interrupted' });
  assert.deepEqual(parseLiveEvent('{"type":"session.tool_call.cancelled","call_ids":["call_1"]}'), cancelled(['call_1']));
  for (const call_ids of [null, [], [1], [''], ['x'.repeat(129)], Array(129).fill('call')]) {
    assert.equal(parseLiveEvent(JSON.stringify({ type: 'session.tool_call.cancelled', call_ids })), null);
  }
});

test('cancelling one tool aborts its signal and promptly releases its batch without a late answer', async () => {
  const signals = new Map<string, AbortSignal>();
  const releases = new Map<string, (value: unknown) => void>();
  const sent: string[] = [];
  const calls = new ToolCalls({
    sendToolOutput: id => sent.push(id), continueDelegate: () => sent.push('continue'),
  }, {
    run: (call, signal) => {
      signals.set(call.callId, signal);
      return new Promise(resolve => { releases.set(call.callId, resolve); });
    },
    lessonStep: () => undefined,
  });
  calls.handle(done('cancelled'));
  calls.handle(done('kept'));
  calls.handle(ended());
  calls.handle(cancelled(['cancelled']));
  const wasAborted = signals.get('cancelled')!.aborted;
  releases.get('kept')!({ ok: true });
  await tick();
  const beforeLateResult = [...sent];
  releases.get('cancelled')!({ ok: true });
  await calls.whenIdle();
  assert.equal(wasAborted, true);
  assert.deepEqual(beforeLateResult, ['kept', 'continue']);
  assert.deepEqual(sent, beforeLateResult);
});

test('cancellation removes an already settled answer while preserving a different batch', async () => {
  let release!: (value: unknown) => void;
  const sent: string[] = [];
  const calls = new ToolCalls({ sendToolOutput: id => sent.push(id), continueDelegate: () => sent.push('continue') }, {
    run: async call => call.callId === 'waiting' ? new Promise(resolve => { release = resolve; }) : { ok: true },
    lessonStep: () => undefined,
  });
  calls.handle(done('settled'));
  calls.handle(done('waiting'));
  calls.handle(done('other', 'other_batch'));
  calls.handle(ended());
  calls.handle(ended('other_batch'));
  await tick();
  calls.handle(cancelled(['settled']));
  release({ ok: true });
  await calls.whenIdle();
  assert.deepEqual(sent, ['other', 'continue', 'waiting', 'continue']);
});

test('cancelling a streamed lesson retires it once and prevents later execution', async () => {
  const aborted: string[] = [];
  const invoked: ToolInvocation[] = [];
  const calls = new ToolCalls({ sendToolOutput: () => undefined, continueDelegate: () => undefined }, {
    run: async call => { invoked.push(call); return { ok: true }; },
    lessonStep: () => undefined,
    lessonAborted: id => aborted.push(id),
  });
  calls.handle({ type: 'tool_started', itemId: 'item', callId: 'lesson', name: 'explain', delegationId: 'batch' });
  calls.handle({ type: 'tool_args', itemId: 'item', delta: '{"steps":[{"id":"one","say":"One"},' });
  calls.handle(cancelled(['lesson']));
  calls.handle(cancelled(['lesson']));
  calls.handle({ ...done('lesson'), itemId: 'item', name: 'explain', arguments: '{"steps":[]}' });
  calls.handle(ended());
  await calls.whenIdle();
  assert.deepEqual(aborted, ['lesson']);
  assert.deepEqual(invoked, []);
});

test('provider interruption clears audible output and immediately accepts a replacement reply', async () => {
  const { input, engine, board, events } = setup({ floorGraceMs: 600 });
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  socket.emit(audio(4000));
  socket.emit({ type: 'session.interrupted' });
  assert.equal(engine.flushes, 1);
  assert.equal(events.at(-1), 'quiet');
  socket.emit(audio(6000));
  assert.equal(engine.played.at(-1)?.readInt16LE(0), 6000);
  assert.equal(events.at(-1), 'speaking');
});

test('provider interruption discards a staged PTT reply before the key is released', async () => {
  const { input, engine, board } = setup();
  input.micOpened(true);
  await tick(30);
  const socket = board.sockets[0]!;
  socket.emit(audio(4000));
  socket.emit({ type: 'session.interrupted' });
  input.micClosed();
  assert.equal(engine.played.length, 0, 'the cancelled generation must not play after key release');
});

test('provider interruption retires the active narration before replacement speech', async () => {
  const phases: string[] = [];
  const { input, board } = setup({ onNarration: (id, phase) => phases.push(`${id}:${phase}`) });
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  input.narrate('line', 'The first lesson line.');
  socket.emit({ type: 'session.output_transcript.delta', delta: 'The first lesson line.', start_ms: 0, end_ms: 300 });
  socket.emit(audio(4000));
  assert.deepEqual(phases, ['line:started']);
  socket.emit({ type: 'session.interrupted' });
  assert.deepEqual(phases, ['line:started', 'line:interrupted']);
});

test('cancellation crosses the real session boundary to retire a desktop tool', async () => {
  let invocation!: { callId: string; name: string; args: Record<string, unknown> };
  const { input, board } = setup({ onToolCall: call => { invocation = call; } });
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  socket.emit({ type: 'response.event', delegation_id: 'batch', event: {
    type: 'response.output_item.done', item: { type: 'function_call', id: 'item', call_id: 'desktop', name: 'list_options', arguments: '{}' },
  } });
  socket.emit({ type: 'response.event', delegation_id: 'batch', event: { type: 'response.completed' } });
  assert.equal(invocation.callId, 'desktop');
  socket.emit({ type: 'session.tool_call.cancelled', call_ids: ['desktop'] });
  input.toolResult('desktop', { ok: true });
  await tick();
  assert.equal(socket.sentFrames().some(frame => frame.type === 'response.item.create'), false);
});

test('an unsolicited closed frame is terminal before the websocket closes and cancels queued input', async () => {
  const socket = new FakeRealtimeSocket();
  const errors: string[] = [];
  const output: Buffer[] = [];
  const session = new LiveSession({ url: 'wss://voice.test/live', instructions: '', voice: 'Puck',
    authorization: async () => 'test-token', socketFactory: () => socket });
  const connecting = session.connect({ onError: error => errors.push(error.code), onAudio: audio => output.push(audio) });
  await Promise.resolve();
  socket.open(); socket.emit({ type: 'session.started', session: { id: 'session' } });
  await connecting;
  assert.equal(session.sendAudio(pcm(2000, 4500)), true, 'leave paced input queued');
  socket.emit({ type: 'session.closed', reason: 'expired', usage: { seconds: 1.25 } });
  const stateAfterClose = session.state;
  const afterClose = socket.sent.length;
  const acceptedLateInput = session.sendAudio(pcm(2000));
  session.sendToolOutput('late-call', '{"ok":true}');
  session.continueDelegate();
  socket.emit(audio(6000));
  socket.emit({ type: 'session.closed', reason: 'expired', usage: { seconds: 99 } });
  await tick(120);
  const lateFrames = socket.sent.length - afterClose;
  socket.close();
  const final = await session.close();
  assert.equal(stateAfterClose, 'error');
  assert.equal(acceptedLateInput, false);
  assert.equal(lateFrames, 0, 'queued microphone input and tool replies must not outlive the session');
  assert.equal(output.length, 0);
  assert.deepEqual(errors, ['connection_lost'], 'the later socket close cannot end the session twice');
  assert.deepEqual(final, { usageSeconds: 1.25 });
});

test('provider expiration ends its owner once and preserves usage even while websocket closure is delayed', async () => {
  const { input, engine, board, events } = setup();
  input.micOpened(false);
  await tick(30);
  input.micClosed();
  const socket = board.sockets[0]!;
  const close = socket.close.bind(socket);
  socket.close = () => undefined;
  socket.emit(audio(4000));
  socket.emit({ type: 'session.closed', reason: 'expired', usage: { seconds: 1.25 } });
  await tick();
  socket.emit({ type: 'session.closed', reason: 'expired', usage: { seconds: 99 } });
  socket.emit(audio(6000));
  const ended = events.filter(event => event.startsWith('ended:'));
  const flushes = engine.flushes;
  const played = engine.played.length;
  close();
  await tick();
  assert.deepEqual(ended, ['ended:connection_lost:1.25']);
  assert.deepEqual(events.filter(event => event.startsWith('ended:')), ended);
  assert.equal(flushes, 1, 'expiration clears native playback before waiting for websocket closure');
  assert.equal(played, 1, 'late provider audio is ignored');
});

test('a provider close before startup rejects the dial and never accepts a delayed started frame', async () => {
  const socket = new FakeRealtimeSocket();
  const session = new LiveSession({ url: 'wss://voice.test/live', instructions: '', voice: 'Puck',
    authorization: async () => 'test-token', socketFactory: () => socket, connectTimeoutMs: 50 });
  const connecting = session.connect({});
  await Promise.resolve();
  socket.open(); socket.emit({ type: 'session.closed', reason: 'expired', usage: { seconds: 0 } });
  await assert.rejects(connecting, /connection was closed/);
  socket.emit({ type: 'session.started', session: { id: 'late' } });
  assert.equal(session.state, 'error');
  assert.equal(session.sendAudio(pcm(2000)), false);
  await session.close();
});
