/**
 * RCA 2026-11-12: muting the microphone in one call left it muted for every later call. The host kept
 * `voiceMuted` after the call ended, the muted gate never opened, no call dialled, and the pill
 * (shown only for a live call) never came up, so there was nothing left to click to unmute.
 *
 * The rule: mute belongs to the call it was made in. A microphone nothing is using starts unmuted.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatchVoiceCommand, type CommandPorts } from '../src/voice-input/hostCommands.js';
import type { Runtime, VoiceHostState } from '../src/voice-input/hostTypes.js';
import type { HostToVoiceInput } from '../src/voice-input/protocol.js';

/** Every command that starts someone using the microphone. */
const STARTS: HostToVoiceInput[] = [
  { t: 'ptt_start' },
  { t: 'toggle_capture' },
  { t: 'handsfree_start' },
  { t: 'handsfree_toggle' },
];

function host(over: Partial<VoiceHostState>) {
  const state = {
    voiceSession: null, liveInput: null, liveSpeaking: false, liveCallUp: false, captureWasOpen: false,
    voiceBinding: null, voiceSessionGeneration: 0, pttHeld: false, handsfreeLocked: false, voiceMuted: true,
    shuttingDown: false, ...over,
  } as unknown as VoiceHostState;
  const ops = {
    applyCaptureGate: () => undefined, send: () => undefined, diag: () => undefined,
    talkKeys: { pressed: () => undefined, released: () => undefined, reset: () => undefined },
  } as unknown as CommandPorts;
  return { state, run: (message: HostToVoiceInput) => dispatchVoiceCommand(state, {} as Runtime, message, ops) };
}

for (const start of STARTS) {
  test(`${start.t} after the muted call ended starts unmuted`, () => {
    const { state, run } = host({ liveCallUp: false });
    run(start);
    assert.equal(state.voiceMuted, false);
  });

  test(`${start.t} during a muted call leaves it muted`, () => {
    const { state, run } = host({ liveCallUp: true });
    run(start);
    assert.equal(state.voiceMuted, true);
  });
}

test('a muted hands-free session stays muted while a key is pressed in it', () => {
  const { state, run } = host({ handsfreeLocked: true });
  run({ t: 'ptt_start' });
  assert.equal(state.voiceMuted, true);
});

test('a muted key press stays muted when a second start arrives while it is held', () => {
  const { state, run } = host({ pttHeld: true });
  run({ t: 'handsfree_start' });
  assert.equal(state.voiceMuted, true);
});
