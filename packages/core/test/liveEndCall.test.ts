/** Explicit hangup must retire the call before closing capture can submit a silence tail. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { VoiceCaptureGate } from '../src/voice-input/captureGate.js';
import { dispatchVoiceCommand, type CommandPorts } from '../src/voice-input/hostCommands.js';
import type { Runtime, VoiceHostState } from '../src/voice-input/hostTypes.js';
import type { HostToVoiceInput } from '../src/voice-input/protocol.js';
import { audioFrames, controlFrames, pcm, setup, tick } from './support/liveHarness.js';

async function liveCapture(t: TestContext) {
  const harness = setup({ tailSilenceMs: 1_500 });
  harness.input.micOpened(false);
  await tick(20);
  harness.engine.mic(pcm(9_000));
  const state = {
    liveInput: harness.input,
    captureWasOpen: true,
    handsfreeLocked: true,
    pttHeld: false,
    voiceMuted: false,
    shuttingDown: false,
    voiceBinding: { spokenReplies: true },
  } as VoiceHostState;
  const active = { engine: { config: () => undefined } } as unknown as Runtime;
  const gate = new VoiceCaptureGate(state, () => undefined);
  t.after(() => gate.dispose());
  const unused = (): never => assert.fail('This test must only change capture.');
  const ports: CommandPorts = {
    applyCaptureGate: () => gate.apply(active),
    bindConversation: async () => unused(), clearBinding: async () => unused(),
    shutdown: async () => unused(), send: unused, diag: unused,
    talkKeys: { pressed: () => undefined, released: () => undefined, reset: () => undefined },
    wake: { setEnabled: () => undefined },
    dictation: { start: () => undefined, stop: () => undefined, cancel: () => undefined, retry: () => undefined },
  };
  const socket = harness.board.sockets[0]!;
  const before = audioFrames(socket).length;
  const run = (message: HostToVoiceInput) => dispatchVoiceCommand(state, active, message, ports);
  return { state, socket, before, run };
}

for (const command of ['end_call', 'handsfree_toggle'] as const) {
  test(`${command} sends no new audio while ending an open microphone call`, async (t) => {
    const { state, socket, before, run } = await liveCapture(t);
    run({ t: command });
    await tick(10);
    assert.equal(audioFrames(socket).length, before, 'hangup must not inject another 1.5 seconds of input');
    assert.equal(state.captureWasOpen, false);
    assert.equal(state.handsfreeLocked, false);
    assert.equal(controlFrames(socket).filter((frame) => frame.type === 'session.close').length, 1);
  });
}

test('releasing capture while retaining the call still submits its normal silence tail', async (t) => {
  const { socket, before, run } = await liveCapture(t);
  run({ t: 'release_voice' });
  assert.equal(audioFrames(socket).length - before, 15);
  assert.equal(controlFrames(socket).filter((frame) => frame.type === 'session.close').length, 0);
});
