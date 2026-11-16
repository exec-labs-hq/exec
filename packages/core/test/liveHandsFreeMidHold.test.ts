/**
 * Pressing Command beside the held Option key switches the hold to hands-free: the microphone stays open
 * after the keys are let go, and the voice must then listen and answer on its own, not wait for a key.
 *
 * Regression: the switch only set the host's flags. The gate was already open, so the live voice was
 * never told, stayed in push-to-talk mode, and the call showed hands-free while it never answered.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatchVoiceCommand, type CommandPorts } from '../src/voice-input/hostCommands.js';
import { VoiceCaptureGate } from '../src/voice-input/captureGate.js';
import type { Runtime, VoiceHostState } from '../src/voice-input/hostTypes.js';
import { pcm, setup, tick } from './support/liveHarness.js';

function host(thinking: boolean[]) {
  const { input, engine } = setup({ onThinking: (v) => thinking.push(v) });
  const state = {
    liveInput: input, voiceMuted: false, pttHeld: false, handsfreeLocked: false, captureWasOpen: false,
    shuttingDown: false, voiceBinding: { spokenReplies: true }, liveSpeaking: false,
  } as unknown as VoiceHostState;
  const runtime = { engine: { config: () => undefined } } as unknown as Runtime;
  const gate = new VoiceCaptureGate(state, () => undefined);
  const ports = {
    applyCaptureGate: (active: Runtime) => gate.apply(active as never),
    talkKeys: { pressed: () => undefined, released: () => undefined, reset: () => undefined },
  } as unknown as CommandPorts;
  const send = (t: string) => dispatchVoiceCommand(state, runtime, { t } as never, ports);
  return { input, engine, state, send, gate };
}

test('hands-free switched on during a hold hears the person and submits their turn, with no key held', async () => {
  const thinking: boolean[] = [];
  const { input, engine, state, send, gate } = host(thinking);
  send('ptt_start');
  await tick(30);
  send('handsfree_toggle');
  assert.equal(state.handsfreeLocked, true);
  assert.equal(state.pttHeld, false);
  // The key is let go: the host sends nothing, because the hold was locked.
  await tick(30);
  engine.speechStart();
  engine.mic(pcm(6_000, 100));
  engine.mic(pcm(6_000, 100));
  engine.speechEnd();
  await tick(400);
  assert.deepEqual(thinking, [true], 'the spoken turn is submitted when speech ends, as in hands-free');
  gate.dispose();
  await input.stop();
});

test('a plain hold still submits nothing until the key is released', async () => {
  const thinking: boolean[] = [];
  const { input, engine, send, gate } = host(thinking);
  send('ptt_start');
  await tick(30);
  engine.speechStart();
  engine.mic(pcm(6_000, 100));
  engine.speechEnd();
  await tick(100);
  assert.deepEqual(thinking, [], 'push-to-talk waits for the key');
  gate.dispose();
  await input.stop();
});
