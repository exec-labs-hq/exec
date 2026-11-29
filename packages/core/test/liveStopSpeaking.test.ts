/**
 * Stopping a lesson cuts the voice off and leaves the person's microphone alone (feature: exec-live).
 * The lesson's stop used to release the microphone instead: the sentence played on, and a hands-free
 * person, or one holding the talk keys, was no longer heard.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatchVoiceCommand, type CommandPorts } from '../src/voice-input/hostCommands.js';
import type { Runtime, VoiceHostState } from '../src/voice-input/hostTypes.js';
import { controlFrames, pcm, said, setup, tick } from './support/liveHarness.js';

test('stop_speaking silences a lesson line mid-sentence, keeps hands-free on and the call up', async () => {
  const phases: string[] = [];
  const { input, engine, board } = setup({ onNarration: (id, phase) => phases.push(`${id}:${phase}`) });
  input.micOpened(false);
  await tick(20);
  engine.mic(pcm(9_000));
  await tick(20);
  const state = { liveInput: input, handsfreeLocked: true, pttHeld: false, voiceMuted: false } as VoiceHostState;
  const unused = (): never => assert.fail('stopping the voice must not touch capture or the call');
  const ports: CommandPorts = {
    applyCaptureGate: unused, bindConversation: async () => unused(), clearBinding: async () => unused(),
    shutdown: async () => unused(), send: unused, diag: () => undefined,
    talkKeys: { pressed: unused, released: unused, reset: unused },
    wake: { setEnabled: unused },
    dictation: { start: () => undefined, stop: () => undefined, cancel: () => undefined, retry: () => undefined },
  };
  const socket = board.sockets[0]!;
  input.narrate('L:0', 'A loop repeats work.');
  socket.emit(said(' A loop repeats work.', 0));
  socket.emit({ type: 'session.output_audio.delta', delta: pcm(8_000, 100).toString('base64') });
  assert.deepEqual(phases, ['L:0:started']);
  const played = engine.played.length;

  dispatchVoiceCommand(state, {} as Runtime, { t: 'stop_speaking' }, ports);
  socket.emit({ type: 'session.output_audio.delta', delta: pcm(8_000, 100).toString('base64') });
  await tick(20);

  assert.deepEqual(phases, ['L:0:started', 'L:0:skipped']);
  assert.equal(engine.played.length, played, 'the rest of the sentence is not played');
  assert.equal(state.handsfreeLocked, true);
  assert.equal(controlFrames(socket).filter((frame) => frame.type === 'session.close').length, 0);
});

test('a queued lesson stays stopped after a service pause longer than the quiet interval', async () => {
  const { input, engine, board } = setup({ lineEndQuietMs: 1500, playoutBufferMs: 1000 });
  input.micOpened(false);
  await tick(20);
  const socket = board.sockets[0]!;
  const audio = { type: 'session.output_audio.delta', delta: pcm(8000, 100).toString('base64') };
  input.narrate('L:0', 'A loop repeats work.');
  socket.emit(said('A loop repeats work.', 0));
  for (let chunk = 0; chunk < 10; chunk += 1) socket.emit(audio);
  input.narrate('L:1', 'A branch chooses a path.');
  assert.equal(controlFrames(socket).filter((frame) => frame.type === 'session.commentary.append').length, 2);

  input.stopSpeaking();
  const playedAtStop = engine.played.length;
  await tick(1650);
  socket.emit(said('A branch chooses a path.', 3000));
  for (let chunk = 0; chunk < 10; chunk += 1) socket.emit(audio);

  assert.equal(engine.played.length, playedAtStop, 'already-requested lesson audio stays cancelled');
});
