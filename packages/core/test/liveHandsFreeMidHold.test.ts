/**
 * Pressing Command beside the held Option key switches the hold to hands-free: the microphone stays open
 * after the keys are let go, and the voice must then listen and answer on its own, not wait for a key.
 *
 * Regression: the switch only set the host's flags. The gate was already open, so the live voice was
 * never told, stayed in push-to-talk mode, and the call showed hands-free while it never answered.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveBinding } from '../src/voice-input/binding.js';
import { dispatchVoiceCommand, type CommandPorts } from '../src/voice-input/hostCommands.js';
import { VoiceCaptureGate } from '../src/voice-input/captureGate.js';
import { activateLiveInput } from '../src/voice-input/liveActivation.js';
import { createLiveBinding } from '../src/voice-input/liveBinding.js';
import type { HostToVoiceInput } from '../src/voice-input/protocol.js';
import type { Runtime, VoiceHostState } from '../src/voice-input/hostTypes.js';
import { FakeEngine, pcm, setup, switchboard, tick } from './support/liveHarness.js';

function host(thinking: boolean[], prebound = true) {
  const rig = prebound ? setup({ onThinking: (v) => thinking.push(v) }) : null;
  const engine = rig?.engine ?? new FakeEngine();
  const board = rig?.board ?? switchboard();
  const state: VoiceHostState = {
    voiceSession: null,
    liveInput: rig?.input ?? null,
    liveSpeaking: false,
    liveThinking: false,
    liveCallUp: false,
    captureWasOpen: false,
    voiceBinding: prebound ? { conversationId: 'c1', model: 'gemini-3.8-live', voice: 'Puck', spokenReplies: true } : null,
    voiceSessionGeneration: 0,
    pttHeld: false,
    handsfreeLocked: false,
    voiceMuted: false,
    shuttingDown: false,
  };
  const shipped: boolean[] = [];
  const runtime = {
    cfg: { realtimeModel: 'gemini-3.8-live', realtimeVoice: 'Puck' },
    apiBaseUrl: 'http://127.0.0.1:8080',
    substrate: engine,
    engineOk: true,
    ensureEngineStarted: async () => true,
    engine: { config: ({ ship_all }: { ship_all?: boolean }) => { if (ship_all !== undefined) shipped.push(ship_all); } },
  } as unknown as Runtime;
  const gate = new VoiceCaptureGate(state, () => undefined);
  const bindConversation: CommandPorts['bindConversation'] = async (active, conversationId, model, voice, spokenReplies) => {
    const binding = resolveBinding(
      state.voiceBinding,
      { conversationId, model, voice, spokenReplies },
      { model: active.cfg.realtimeModel, voice: active.cfg.realtimeVoice },
    );
    state.voiceBinding = binding;
    gate.apply(active, false);
    active.engine.config({ ship_all: binding.spokenReplies });
    if (!binding.spokenReplies) return;
    const live = createLiveBinding({
      conversationId: () => state.voiceBinding?.conversationId ?? null,
      voice: binding.voice,
      substrate: active.substrate,
      apiBaseUrl: active.apiBaseUrl,
      accessToken: async () => 'exec-token',
      socketFactory: (url) => board.factory(url),
      send: () => undefined,
      newId: () => 'live_bound_1',
      onSpeaking: (s) => { state.liveSpeaking = s; },
      onThinking: (v) => { state.liveThinking = v; thinking.push(v); },
      onCall: (up) => { state.liveCallUp = up; },
      onUnavailable: () => undefined,
    });
    state.liveInput = live;
    activateLiveInput(live, gate.open, state.pttHeld);
  };
  const ports = {
    bindConversation,
    clearBinding: async () => { await state.liveInput?.stop(); state.liveInput = null; state.voiceBinding = null; },
    applyCaptureGate: (active: Runtime) => gate.apply(active),
    shutdown: async () => undefined,
    send: () => undefined,
    diag: () => undefined,
    talkKeys: { pressed: () => undefined, released: () => undefined, reset: () => undefined },
    wake: { setEnabled: () => undefined },
    dictation: { start: () => undefined, stop: () => undefined, cancel: () => undefined, retry: () => undefined },
  } satisfies CommandPorts;
  const send = (message: HostToVoiceInput | HostToVoiceInput['t']) =>
    dispatchVoiceCommand(state, runtime, (typeof message === 'string' ? { t: message } : message) as HostToVoiceInput, ports);
  return { engine, state, send, gate, shipped, stop: async () => { gate.dispose(); await state.liveInput?.stop(); } };
}

for (const lock of ['handsfree_toggle', 'handsfree_start'] as const) {
  test(`${lock} during a hold lets speech ending submit a hands-free turn`, async (t) => {
    const thinking: boolean[] = [];
    const { engine, state, send, stop } = host(thinking);
    t.after(stop);
    send('ptt_start');
    await tick(30);
    send(lock);
    // Releasing the physical keys leaves the locked microphone open.
    await tick(30);
    engine.speechStart();
    engine.mic(pcm(6_000, 100));
    engine.mic(pcm(6_000, 100));
    if (lock === 'handsfree_start') send(lock);
    engine.speechEnd();
    await tick(400);
    assert.deepEqual(thinking, [true], 'the spoken turn is submitted when speech ends, as in hands-free');
    assert.equal(state.handsfreeLocked, true);
    assert.equal(state.pttHeld, false);
  });
}

test('a late bind_conversation command opens startLive directly in hands-free after ptt_start + handsfree_toggle or handsfree_start', async (t) => {
  for (const lock of ['handsfree_toggle', 'handsfree_start'] as const) {
    const thinking: boolean[] = [];
    const { engine, state, send, shipped, stop } = host(thinking, false);
    t.after(stop);
    send('ptt_start');
    send(lock);
    send({ t: 'bind_conversation', conversation_id: 'c1', spoken_replies: true });
    // Late physical key release after hands-free lock must leave the newly bound call open in hands-free mode.
    send('ptt_stop');
    await tick(30);
    assert.deepEqual(shipped, [true]);
    assert.equal(state.handsfreeLocked, true);
    assert.equal(state.pttHeld, false);

    engine.speechStart();
    engine.mic(pcm(6_000, 100));
    engine.mic(pcm(6_000, 100));
    engine.speechEnd();
    await tick(400);
    assert.deepEqual(thinking, [true], `${lock}: speech end submits a hands-free turn through real bind_conversation -> startLive`);
  }
});

test('a plain hold still submits nothing until the key is released', async () => {
  const thinking: boolean[] = [];
  const { engine, send, stop } = host(thinking);
  send('ptt_start');
  await tick(30);
  engine.speechStart();
  engine.mic(pcm(6_000, 100));
  engine.speechEnd();
  await tick(100);
  assert.deepEqual(thinking, [], 'push-to-talk waits for the key');
  await stop();
});
