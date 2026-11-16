/** Tool outputs resume their provider run; local reply ownership cannot replace that protocol step. */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { delegateVoice } from '../src/voice/live/delegateVoice.js';
import { LiveCall } from '../src/voice/live/LiveCall.js';
import { LiveSession } from '../src/voice/live/LiveSession.js';
import { Playback } from '../src/voice/live/Playback.js';
import { reservesDelegateVoice, taskAdmissionOutput } from '../src/voice/live/taskAdmission.js';
import { TaskVoice } from '../src/voice/live/TaskVoice.js';
import { ToolCalls, type ToolRunner } from '../src/voice/live/ToolCalls.js';
import { LIVE_TOOLS } from '../src/voice/live/tools.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';

interface Invocation { name: string; args?: Record<string, unknown> }

function emitBatch(calls: ToolCalls, invocations: Invocation[]): void {
  invocations.forEach(({ name, args = {} }, index) => calls.handle({
    type: 'tool_call', delegationId: 'run', itemId: `item-${index}`, callId: `call-${index}`,
    name, arguments: JSON.stringify(args),
  }));
  calls.handle({ type: 'delegate_ended', delegationId: 'run', status: 'completed' });
}

async function batch(t: TestContext, invocations: Invocation[], run: ToolRunner['run']) {
  const outputs: Array<{ callId: string; value: Record<string, unknown> }> = [];
  const reservations: boolean[] = [];
  let continuations = 0;
  const calls = new ToolCalls({
    sendToolOutput: (callId, output) => outputs.push({ callId, value: JSON.parse(output) as Record<string, unknown> }),
    continueDelegate: (reserve = true) => { continuations += 1; reservations.push(reserve); },
  }, { run }, 100);
  t.after(() => calls.cancelAll());
  emitBatch(calls, invocations);
  await calls.whenIdle();
  return { outputs, continuations, reservations };
}

test('successful task admission sends its output and resumes the provider run once', async t => {
  const result = await batch(t, [{ name: 'start_task', args: { request: 'Run the check.' } }], async () => taskAdmissionOutput('started'));
  assert.equal(result.outputs.length, 1);
  assert.deepEqual(result.outputs[0], { callId: 'call-0', value: taskAdmissionOutput('started') });
  assert.equal(result.continuations, 1);
  assert.deepEqual(result.reservations, [true]);
});

test('fresh task admission requests one spoken acknowledgement before the worker result', () => {
  const output = taskAdmissionOutput('started');
  assert.equal(output.acknowledge, true);
  assert.equal(reservesDelegateVoice(output), true);
  assert.match(String(output.note), /brief.*acknowledgement/i);
  assert.match(String(output.note), /working on it/i);
});

test('duplicate task admission stays quiet and does not reserve another reply', async t => {
  const output = taskAdmissionOutput('duplicate');
  assert.notEqual(output.acknowledge, true);
  assert.equal(reservesDelegateVoice(output), false);
  assert.match(String(output.note), /No spoken update is needed now/);
  const result = await batch(t, [{ name: 'start_task' }], async () => output);
  assert.equal(result.continuations, 1);
  assert.deepEqual(result.reservations, [false]);
});

for (const admission of ['busy', 'empty'] as const) {
  test(`${admission} task admission still continues so its refusal can be explained`, async t => {
    const result = await batch(t, [{ name: 'start_task' }], async () => taskAdmissionOutput(admission));
    assert.equal(result.outputs[0]?.value.ok, false);
    assert.equal(result.continuations, 1);
  });
}

test('a failed task runner still continues once', async t => {
  const result = await batch(t, [{ name: 'start_task' }], async () => ({ ok: false, error: 'The request could not start.' }));
  assert.equal(result.outputs[0]?.value.ok, false);
  assert.equal(result.continuations, 1);
});

test('a thrown task runner still continues once without exposing its raw error', async t => {
  const result = await batch(t, [{ name: 'start_task' }], async () => { throw new Error('private failure'); });
  assert.equal(result.outputs[0]?.value.ok, false);
  assert.doesNotMatch(JSON.stringify(result.outputs), /private failure/);
  assert.equal(result.continuations, 1);
});

test('an unrelated UI function still continues to report its result', async t => {
  const result = await batch(t, [{ name: 'switch_project' }], async () => ({ ok: true }));
  assert.equal(result.outputs.length, 1);
  assert.equal(result.continuations, 1);
});

test('a batch mixing successful task admission and UI work still continues exactly once', async t => {
  const result = await batch(t, [{ name: 'start_task' }, { name: 'switch_project' }], async call =>
    call.name === 'start_task' ? taskAdmissionOutput('started') : { ok: true });
  assert.equal(result.outputs.length, 2);
  assert.equal(result.continuations, 1);
});

async function liveWorker(t: TestContext, initialAudio: boolean, options: {
  playoutBufferMs?: number; lineEndQuietMs?: number; beforeAdmissionMs?: number;
} = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 });
  t.mock.method(performance, 'now', () => Date.now());
  const socket = new FakeRealtimeSocket();
  let created!: () => void;
  const ready = new Promise<void>(resolve => { created = resolve; });
  const session = new LiveSession({
    url: 'wss://voice.test/live',
    instructions: '', voice: 'marin', tools: LIVE_TOOLS, authorization: async () => 'test-only-token',
    socketFactory: () => { created(); return socket; },
  });
  const connecting = session.connect({});
  await ready;
  socket.open();
  socket.emit({ type: 'session.started', session: { id: 'session' } });
  await connecting;
  let taskVoice: TaskVoice | null = null;
  const playback = new Playback({
    substrate: { play: () => undefined, flush: () => undefined },
    lineEndQuietMs: options.lineEndQuietMs ?? 600,
    ...(options.playoutBufferMs === undefined ? {} : { playoutBufferMs: options.playoutBufferMs }),
    onSpeaking: () => taskVoice?.release(), onOpen: () => taskVoice?.release(), touch: () => undefined,
    lines: { voiceStarted: () => undefined, voiceStopped: () => undefined, interrupted: () => undefined },
  });
  taskVoice = new TaskVoice(session, playback);
  let finishWorker!: () => void;
  const workerReady = new Promise<void>(resolve => { finishWorker = resolve; });
  const call = new LiveCall(taskVoice, {
    async *run() { await workerReady; yield { type: 'done', text: 'The check printed voice continuity check.' }; },
  });
  const tools = new ToolCalls(delegateVoice(session, playback), {
    run: async invocation => taskAdmissionOutput(call.handle({
      id: invocation.callId, offsetMs: 0, request: String(invocation.args.request), context: [],
    })),
  }, 100);
  t.after(async () => {
    tools.cancelAll(); call.cancelAll(); finishWorker(); playback.silence();
    await call.whenIdle();
    socket.close(); await session.close();
  });
  const initialSpeech = Buffer.alloc(4_800);
  for (let offset = 0; offset < initialSpeech.length; offset += 2) initialSpeech.writeInt16LE(2_000, offset);
  const speak = () => playback.voice(initialSpeech);
  if (initialAudio) speak();
  if (options.beforeAdmissionMs !== undefined) t.mock.timers.tick(options.beforeAdmissionMs);
  const ownershipBeforeAdmission = { speaking: playback.speaking, pending: playback.pending, responding: playback.responding };
  emitBatch(tools, [{ name: 'start_task', args: { request: 'Run the check.' } }]);
  await tools.whenIdle();
  const commentary = () => socket.sentFrames().filter(frame => frame.type === 'session.commentary.append');
  return {
    socket, playback, ownershipBeforeAdmission, speak, commentary, release: () => taskVoice?.release(),
    finish: async () => { finishWorker(); await call.whenIdle(); },
  };
}

const ownedReplies = [
  { name: 'audible speech', options: {}, quietMs: 600,
    ownership: { speaking: true, pending: false, responding: true }, advance: [601] },
  { name: 'prebuffered speech', options: { playoutBufferMs: 1_000 }, quietMs: 600,
    ownership: { speaking: false, pending: true, responding: false }, advance: [1_000, 601] },
  { name: 'an intra-reply quiet interval', options: { lineEndQuietMs: 1_500, beforeAdmissionMs: 700 }, quietMs: 1_500,
    ownership: { speaking: false, pending: false, responding: true }, advance: [801] },
];

for (const scenario of ownedReplies) {
  test(`task admission resumes the provider during ${scenario.name} and retains reply reservation`, async t => {
    const { socket, ownershipBeforeAdmission, commentary, finish, speak, release } = await liveWorker(t, true, scenario.options);
    assert.deepEqual(ownershipBeforeAdmission, scenario.ownership, 'ownership comes from actual PCM and clock events');
    const frames = socket.sentFrames().filter(frame => frame.type === 'response.item.create' || frame.type === 'response.create');
    assert.deepEqual(frames.map(frame => frame.type), ['response.item.create', 'response.create'],
      'function output must be followed by one continuation regardless of local playback ownership');
    await finish();
    assert.equal(commentary().length, 0, 'a fast worker cannot interrupt owned speech');
    for (const elapsed of scenario.advance) t.mock.timers.tick(elapsed);
    assert.equal(commentary().length, 0, 'the continuation owns its first PCM even after earlier speech becomes quiet');
    speak();
    t.mock.timers.tick(scenario.quietMs + 1);
    assert.deepEqual(commentary().map(frame => frame.content), [
      'The check printed voice continuity check.',
    ]);
    release(); release();
    assert.equal(commentary().length, 1, 'the verified result follows the continuation once its speech becomes quiet');
  });
}

test('a fast result before any reply PCM retains continuation and first-audio ownership', async t => {
  const { socket, commentary, finish, speak } = await liveWorker(t, false);
  assert.equal(socket.sentFrames().filter(frame => frame.type === 'response.create').length, 1);
  await finish();
  assert.equal(commentary().length, 0, 'the requested reply owns the voice before its first audio');
  t.mock.timers.tick(600);
  assert.equal(commentary().length, 0, 'quiet alone cannot end a reply that has not started');
  speak();
  t.mock.timers.tick(601);
  assert.equal(commentary().length, 1, 'the worker result follows actual reply PCM and its quiet boundary');
});

test('cancelling all reserve-owning tool calls of a flushed batch releases expectVoice immediately', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 });
  t.mock.method(performance, 'now', () => Date.now());
  const socket = new FakeRealtimeSocket();
  let created!: () => void;
  const ready = new Promise<void>(resolve => { created = resolve; });
  const session = new LiveSession({
    url: 'wss://voice.test/live',
    instructions: '', voice: 'marin', tools: LIVE_TOOLS, authorization: async () => 'test-only-token',
    socketFactory: () => { created(); return socket; },
  });
  const connecting = session.connect({ onTool: event => tools.handle(event) });
  await ready;
  socket.open();
  socket.emit({ type: 'session.started', session: { id: 'session' } });
  await connecting;
  let taskVoice: TaskVoice | null = null;
  const playback = new Playback({
    substrate: { play: () => undefined, flush: () => undefined },
    onSpeaking: () => taskVoice?.release(), onOpen: () => taskVoice?.release(), touch: () => undefined,
    lines: { voiceStarted: () => undefined, voiceStopped: () => undefined, interrupted: () => undefined },
  });
  taskVoice = new TaskVoice(session, playback);
  const tools = new ToolCalls(delegateVoice(session, playback), {
    run: async invocation => invocation.name === 'start_task'
      ? taskAdmissionOutput('started')
      : { ok: true, passedTo: 'run the check' },
  }, 100);
  t.after(async () => {
    tools.cancelAll(); taskVoice?.clear(); playback.silence();
    socket.close(); await session.close();
  });

  // Single reserve-owning call flushes, then gets cancelled before any audio arrives, followed by worker done.
  emitBatch(tools, [{ name: 'steer_task', args: { idea: 'focus on login' } }]);
  await tools.whenIdle();
  assert.equal(playback.responding, true);
  socket.emit({ type: 'session.tool_call.cancelled', call_ids: ['call-0'] });
  assert.equal(playback.responding, false, 'cancelling the reserve-owning tool call must release expectVoice immediately');
  taskVoice.append('commentary', 'd1', 'The login check passed.');
  const commentary = () => socket.sentFrames().filter(frame => frame.type === 'session.commentary.append');
  assert.deepEqual(commentary().map(frame => frame.content), ['The login check passed.']);

  // Reset audio ownership via reply audio + quiet so we can test a multi-call batch too.
  const loud = Buffer.alloc(4_800);
  for (let offset = 0; offset < loud.length; offset += 2) loud.writeInt16LE(2_000, offset);
  playback.voice(loud);
  t.mock.timers.tick(1_501);
  assert.equal(playback.responding, false);

  // Multi-call batch: cancelling one of two reserve-owning calls keeps the reservation until all are cancelled.
  tools.handle({ type: 'tool_call', delegationId: 'run2', itemId: 'i-a', callId: 'call-a', name: 'start_task', arguments: '{"request":"a"}' });
  tools.handle({ type: 'tool_call', delegationId: 'run2', itemId: 'i-b', callId: 'call-b', name: 'switch_project', arguments: '{"project":"vox"}' });
  tools.handle({ type: 'delegate_ended', delegationId: 'run2', status: 'completed' });
  await tools.whenIdle();
  assert.equal(playback.responding, true);
  taskVoice.append('commentary', 'd2', 'Held until both calls cancel.');
  assert.equal(commentary().length, 1);
  socket.emit({ type: 'session.tool_call.cancelled', call_ids: ['call-a'] });
  assert.equal(playback.responding, true, 'uncancelled sibling call still owns the reservation');
  assert.equal(commentary().length, 1);
  socket.emit({ type: 'session.tool_call.cancelled', call_ids: ['call-b'] });
  assert.deepEqual(commentary().map(frame => frame.content), ['The login check passed.', 'Held until both calls cancel.'],
    'once all reserve-owning calls cancel, tool reservation releases so held commentary speaks immediately');
  assert.equal(playback.responding, true, 'newly spoken commentary now owns its own reply reservation');
});
