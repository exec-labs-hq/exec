import assert from 'node:assert/strict';
import test from 'node:test';
import { VoiceCaptureGate, type CaptureState } from '../src/voice-input/captureGate.js';
import { audioFrames, pcm, setup as liveSetup, startTask, tick } from './support/liveHarness.js';

const LIMIT_MS = 180_000;
function setup(now: () => number = () => Date.now()) {
  const edges: string[] = [];
  const engineMuted: boolean[] = [];
  const state: CaptureState = {
    voiceMuted: false, pttHeld: false, handsfreeLocked: false, captureWasOpen: false,
    shuttingDown: false, voiceBinding: { spokenReplies: true },
    liveInput: { micOpened: ptt => edges.push(`open:${ptt}`), micClosed: () => edges.push('submit') },
  };
  const gate = new VoiceCaptureGate(state, () => edges.push('snapshot'), now);
  const active = { engine: { config: (next: { muted?: boolean }) => { if (next.muted !== undefined) engineMuted.push(next.muted); } } };
  return { state, gate, active, edges, engineMuted };
}

for (const ptt of [false, true]) {
  test(`a ${ptt ? 'held' : 'hands-free'} request closes and submits at exactly three minutes`, t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const { state, gate, active, edges, engineMuted } = setup();
    state.pttHeld = ptt; state.handsfreeLocked = !ptt;
    gate.apply(active);
    t.mock.timers.tick(LIMIT_MS - 1);
    assert.equal(gate.open, true);
    assert.equal(edges.includes('submit'), false);
    t.mock.timers.tick(1);
    assert.equal(gate.open, false, 'the three-minute maximum must close capture without a key release');
    assert.equal(state.pttHeld, false);
    assert.equal(state.handsfreeLocked, false);
    assert.equal(engineMuted.at(-1), true, 'native input must be muted at the same boundary');
    assert.equal(edges.filter(e => e === 'submit').length, 1, 'submit once, never end the call');
  });
}

test('repeated open commands cannot extend a request beyond the hard maximum', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const { state, gate, active } = setup();
  state.handsfreeLocked = true; gate.apply(active);
  t.mock.timers.tick(LIMIT_MS - 1);
  gate.apply(active);
  t.mock.timers.tick(1);
  assert.equal(gate.open, false);
});

test('closing early cancels the old deadline and the next request gets its own maximum', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const { state, gate, active, edges } = setup();
  state.handsfreeLocked = true; gate.apply(active);
  t.mock.timers.tick(100_000);
  state.handsfreeLocked = false; gate.apply(active);
  state.handsfreeLocked = true; gate.apply(active);
  t.mock.timers.tick(80_000);
  assert.equal(gate.open, true, 'a previous request must not close the replacement');
  t.mock.timers.tick(100_000);
  assert.equal(gate.open, false);
  assert.equal(edges.filter(e => e === 'submit').length, 2);
});

test('checking a frame at the deadline closes input even before its timer runs', t => {
  let now = 0;
  const { state, gate, active, edges } = setup(() => now);
  t.after(() => gate.dispose());
  state.handsfreeLocked = true; gate.apply(active);
  now = LIMIT_MS;
  assert.equal(gate.check(), true);
  assert.equal(gate.open, false);
  assert.equal(gate.check(), false, 'expiry cannot submit twice');
  assert.equal(edges.filter(e => e === 'submit').length, 1);
});

test('authentication retirement cancels the timer before another account can reopen capture', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const { state, gate, active } = setup();
  state.handsfreeLocked = true; gate.apply(active);
  t.mock.timers.tick(100_000);
  gate.dispose(); // The authentication retirement path closes the old capture and invalidates its timer.
  state.handsfreeLocked = false; state.captureWasOpen = false;
  state.handsfreeLocked = true; gate.apply(active);
  t.mock.timers.tick(80_000);
  assert.equal(gate.open, true);
  t.mock.timers.tick(100_000);
  assert.equal(gate.open, false);
});

test('the limit does not change dictation capture', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const { state, gate, active } = setup();
  state.voiceBinding = { spokenReplies: false };
  state.pttHeld = true; gate.apply(active);
  t.mock.timers.tick(LIMIT_MS * 2);
  assert.equal(gate.open, true);
});

test('the real live input submits once, ignores further microphone frames and retains background work', async t => {
  let now = 0;
  const thinking: boolean[] = [];
  const live = liveSetup({ idleMs: 500_000, onThinking: value => thinking.push(value) });
  const { state, gate, active, engineMuted } = setup(() => now);
  t.after(() => gate.dispose());
  state.liveInput = live.input;
  state.handsfreeLocked = true; gate.apply(active);
  await tick(30);
  const socket = live.board.sockets[0]!;
  live.engine.mic(pcm(4000));
  startTask(socket, 'existing', 'Finish the existing job');
  await tick(10);
  const before = audioFrames(socket).length;
  now = LIMIT_MS;
  gate.check();
  assert.equal(engineMuted.at(-1), true);
  assert.equal(audioFrames(socket).length, before + 3, 'normal end-of-turn silence is sent once');
  live.engine.mic(pcm(5000));
  assert.equal(audioFrames(socket).length, before + 3, 'overdue real input cannot reach the provider');
  assert.equal(socket.closed, false, 'closing capture must not hang up or cancel tools');
  assert.equal(thinking.at(-1), true);
  // The delegate's acknowledgement is heard first; the finished work is told after it, as in a real call.
  socket.emit({ type: 'session.output_audio.delta', delta: pcm(9000).toString('base64') });
  await tick(650);
  live.input.update('existing', 'done', 'Finished after the cutoff.');
  await tick(10);
  assert.ok(socket.sentFrames().some(frame => JSON.stringify(frame).includes('Finished after the cutoff.')));
  state.handsfreeLocked = true; gate.apply(active);
  live.engine.mic(pcm(6000));
  assert.equal(live.board.dials(), 1, 'the next hotkey retains the same live conversation');
  assert.equal(Buffer.from(audioFrames(socket).at(-1)!.audio as string, 'base64').readInt16LE(0), 6000);
});

test('expiry during connection preserves captured words and sends the turn ending after connection', async t => {
  let now = 0;
  const live = liveSetup();
  const { state, gate, active } = setup(() => now);
  t.after(() => gate.dispose());
  state.liveInput = live.input;
  state.handsfreeLocked = true; gate.apply(active);
  live.engine.mic(pcm(4000));
  now = LIMIT_MS; gate.check();
  live.engine.mic(pcm(5000));
  await tick(40);
  const frames = audioFrames(live.board.sockets[0]!);
  const levels = frames.map(frame => Buffer.from(frame.audio as string, 'base64').readInt16LE(0));
  assert.deepEqual(levels, [4000, 0, 0, 0], 'captured speech then one silence tail, excluding overdue audio');
  assert.equal(live.board.sockets[0]!.closed, false);
});
