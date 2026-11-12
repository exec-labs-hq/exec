/** Holding the talk keys in silence locks hands-free; talking after letting go is noticed once. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VoiceCaptureGate } from '../src/voice-input/captureGate.js';
import { dispatchVoiceCommand, type CommandPorts } from '../src/voice-input/hostCommands.js';
import type { Runtime, VoiceHostState } from '../src/voice-input/hostTypes.js';
import { TalkKeys } from '../src/voice-input/talkKeys.js';

const LOCK_MS = 40;
const WATCH_MS = 60;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function setup(patch: Partial<VoiceHostState> = {}) {
  const opened: boolean[] = [];
  const engine: Array<Record<string, unknown>> = [];
  const log = { watch: [] as boolean[], unheard: 0, published: 0 };
  const state = {
    liveInput: { micOpened: (ptt: boolean) => opened.push(ptt), micClosed: () => undefined, endCall: async () => undefined },
    liveSpeaking: false, captureWasOpen: false, handsfreeLocked: false, pttHeld: false,
    voiceMuted: false, shuttingDown: false, voiceBinding: { spokenReplies: true },
    ...patch,
  } as unknown as VoiceHostState;
  const active = { engine: { config: (c: Record<string, unknown>) => engine.push(c) } } as unknown as Runtime;
  const gate = new VoiceCaptureGate(state, () => undefined);
  const keys = new TalkKeys(state, {
    applyCaptureGate: () => gate.apply(active),
    watchSpeech: (on) => log.watch.push(on),
    unheard: () => { log.unheard += 1; },
    publish: () => { log.published += 1; },
  }, LOCK_MS, WATCH_MS);
  const ports = { applyCaptureGate: () => gate.apply(active), talkKeys: keys } as unknown as CommandPorts;
  const run = (t: 'ptt_start' | 'ptt_stop' | 'end_call') => dispatchVoiceCommand(state, active, { t }, ports);
  const close = () => { keys.reset(); gate.dispose(); };
  return { state, keys, run, opened, engine, log, close };
}

test('holding in silence locks: the turn goes hands-free and stays open after release', async (t) => {
  const s = setup();
  t.after(s.close);
  s.run('ptt_start');
  assert.equal(s.keys.isArming, true);
  await wait(LOCK_MS * 2);
  assert.equal(s.keys.isArming, false);
  assert.deepEqual(s.opened, [true, false], 'the open turn switched to hands-free');
  s.run('ptt_stop');
  assert.equal(s.state.handsfreeLocked, true);
  assert.deepEqual(s.engine.at(-1), { muted: false }, 'the microphone stayed open');
  assert.deepEqual(s.log.watch, [], 'a locked call is not deaf, so nothing is watched');
});

test('speaking while held keeps arming active and still locks hands-free after the hold completes', async (t) => {
  const s = setup();
  t.after(s.close);
  s.run('ptt_start');
  s.keys.heardSpeech();
  assert.equal(s.keys.isArming, true, 'speaking while holding the talk keys must not cancel the lock countdown');
  assert.equal(s.log.published, 0, 'the snapshot stays in arming while the countdown progresses');
  await wait(LOCK_MS * 2);
  assert.equal(s.keys.isArming, false);
  assert.equal(s.state.handsfreeLocked, true, 'completing the hold while talking locks hands-free');
  s.run('ptt_stop');
  assert.equal(s.state.handsfreeLocked, true);
  assert.deepEqual(s.engine.at(-1), { muted: false }, 'the microphone stays open after releasing into hands-free');
});

test('releasing before the hold completes or ending the call on Escape disarms and closes capture', async (t) => {
  const s = setup();
  t.after(s.close);
  s.run('ptt_start');
  s.keys.heardSpeech();
  s.run('ptt_stop');
  assert.equal(s.keys.isArming, false, 'releasing before 10s disarms the lock timer');
  assert.equal(s.state.handsfreeLocked, false);
  assert.deepEqual(s.engine.at(-1), { muted: true });

  s.run('ptt_start');
  assert.equal(s.keys.isArming, true);
  s.run('end_call');
  assert.equal(s.keys.isArming, false, 'Escape (end_call) cancels the lock timer immediately');
  await wait(LOCK_MS * 2);
  assert.equal(s.state.handsfreeLocked, false);
});

test('assistant echo while held preserves the silent hold-to-lock press', async (t) => {
  const s = setup({ liveSpeaking: true });
  t.after(s.close);
  s.run('ptt_start');
  s.keys.heardSpeech();
  assert.equal(s.keys.isArming, true, 'assistant audio is not the person speaking');
  assert.equal(s.log.published, 0, 'echo does not change the arming snapshot');
  await wait(LOCK_MS * 2);
  assert.equal(s.state.handsfreeLocked, true);
  s.run('ptt_stop');
  assert.deepEqual(s.engine.at(-1), { muted: false }, 'release keeps the locked microphone open');
});

test('a short press never locks, and a muted or locked press never arms', async (t) => {
  for (const patch of [{}, { voiceMuted: true }, { handsfreeLocked: true }]) {
    const s = setup(patch);
    t.after(s.close);
    s.run('ptt_start');
    if (Object.keys(patch).length > 0) assert.equal(s.keys.isArming, false);
    s.run('ptt_stop');
  }
  await wait(LOCK_MS * 2);
});

test('talking after release is reported once, and only while the call is deaf', async (t) => {
  const s = setup();
  t.after(s.close);
  s.run('ptt_start');
  s.keys.heardSpeech();
  s.run('ptt_stop');
  assert.deepEqual(s.log.watch, [true]);
  s.keys.heardSpeech();
  s.keys.heardSpeech();
  assert.equal(s.log.unheard, 1);
  assert.deepEqual(s.log.watch, [true, false], 'one report ends the watch');
});

test('the voice\'s own reply, a pressed key, or the end of the window is never reported', async (t) => {
  const s = setup();
  t.after(s.close);
  s.run('ptt_stop');
  s.state.liveSpeaking = true;
  s.keys.heardSpeech();
  s.state.liveSpeaking = false;
  s.run('ptt_start');
  assert.deepEqual(s.log.watch, [true, false], 'pressing again stops the watch');
  s.keys.heardSpeech();
  s.run('ptt_stop');
  await wait(WATCH_MS * 2);
  s.keys.heardSpeech();
  assert.equal(s.log.unheard, 0);
  assert.deepEqual(s.log.watch, [true, false, true, false]);
});

test('without a spoken call nothing is watched, and reset cancels a pending lock', async (t) => {
  const s = setup({ liveInput: null });
  t.after(s.close);
  s.run('ptt_stop');
  assert.deepEqual(s.log.watch, []);
  s.run('ptt_start');
  s.keys.reset();
  await wait(LOCK_MS * 2);
  assert.equal(s.state.handsfreeLocked, false);
});
