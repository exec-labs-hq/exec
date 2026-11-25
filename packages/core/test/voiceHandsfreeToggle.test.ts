/** `handsfree_toggle`: one command flips hands-free mode on the host, whoever started the call. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatchVoiceCommand, type CommandPorts } from '../src/voice-input/hostCommands.js';
import type { Runtime, VoiceHostState } from '../src/voice-input/hostTypes.js';
import { parseHostToVoiceInput } from '../src/voice-input/protocolParse.js';
import type { HostToVoiceInput } from '../src/voice-input/protocol.js';
import { MAX_SPOKEN_REQUEST_MS, VoiceCaptureGate } from '../src/voice-input/captureGate.js';

const TOGGLE: HostToVoiceInput = { t: 'handsfree_toggle' };

function setup(over: Partial<VoiceHostState> = {}) {
  const calls: string[] = [];
  const gates: boolean[] = [];
  const state = {
    voiceSession: null,
    liveInput: {
      micOpened: (pushToTalk: boolean) => { calls.push(`micOpened:${pushToTalk}`); },
      endCall: async () => { calls.push('endCall'); },
    },
    liveSpeaking: false, liveCallUp: true, captureWasOpen: false, voiceBinding: null,
    voiceSessionGeneration: 0, pttHeld: false, handsfreeLocked: false, voiceMuted: false, shuttingDown: false,
    ...over,
  } as unknown as VoiceHostState;
  const ops = {
    applyCaptureGate: () => {
      const open = !state.voiceMuted && (state.pttHeld || state.handsfreeLocked);
      gates.push(open);
      calls.push(`gate:${open}`);
    },
    send: () => {}, diag: () => {},
    talkKeys: { pressed: () => {}, released: () => {}, reset: () => {} },
  } as unknown as CommandPorts;
  const run = (m: HostToVoiceInput) => dispatchVoiceCommand(state, {} as Runtime, m, ops);
  return { state, calls, gates, run };
}

test('handsfree_toggle parses only as an empty command', () => {
  assert.deepEqual(parseHostToVoiceInput({ t: 'handsfree_toggle' }), { t: 'handsfree_toggle' });
  assert.equal(parseHostToVoiceInput({ t: 'handsfree_toggle', extra: 1 }), null);
});

test('toggle on clears ptt, opens the gate and keeps the call', () => {
  const { state, calls, run } = setup({ pttHeld: true });
  run(TOGGLE);
  assert.equal(state.handsfreeLocked, true);
  assert.equal(state.pttHeld, false);
  assert.deepEqual(calls, ['micOpened:false', 'gate:true']);
});

test('toggle off clears both flags, closes the gate and ends the live call', () => {
  const { state, calls, run } = setup({ handsfreeLocked: true, pttHeld: true });
  run(TOGGLE);
  assert.equal(state.handsfreeLocked, false);
  assert.equal(state.pttHeld, false);
  assert.deepEqual(calls, ['endCall', 'gate:false']);
});

test('two toggles on then off, with a call started elsewhere', () => {
  const { state, calls, run } = setup();
  run(TOGGLE);
  run(TOGGLE);
  assert.equal(state.handsfreeLocked, false);
  assert.deepEqual(calls, ['gate:true', 'endCall', 'gate:false']);
});

test('muted: toggle on keeps the gate closed, and a later release keeps it closed', () => {
  const { state, gates, run } = setup({ voiceMuted: true });
  run(TOGGLE);
  assert.equal(state.handsfreeLocked, true);
  run({ t: 'release_voice' });
  assert.equal(state.handsfreeLocked, false);
  assert.deepEqual(gates, [false, false]);
});

test('release after toggle on closes the gate; toggle then re-enables', () => {
  const { state, gates, run } = setup();
  run(TOGGLE);
  run({ t: 'ptt_stop' });
  assert.equal(state.handsfreeLocked, true, 'ptt release does not drop hands-free');
  assert.deepEqual(gates, [true], 'a key-up with no hold in progress does not re-apply the gate');
  run({ t: 'release_voice' });
  run(TOGGLE);
  assert.deepEqual(gates, [true, false, true]);
});

/** Contract (docs/contracts/ipc.md): expiry closes capture but keeps the call; the next toggle is a fresh request. */
function withGate(now: () => number) {
  const calls: string[] = [];
  const state = {
    voiceSession: null,
    liveInput: { micOpened: () => calls.push('micOpened'), micClosed: () => calls.push('micClosed'), endCall: async () => { calls.push('endCall'); } },
    captureWasOpen: false, voiceBinding: { spokenReplies: true },
    pttHeld: false, handsfreeLocked: false, voiceMuted: false, shuttingDown: false,
  } as unknown as VoiceHostState;
  const active = { engine: { config: (c: { muted: boolean }) => calls.push(`muted:${c.muted}`) } } as unknown as Runtime;
  const gate = new VoiceCaptureGate(state, () => {}, now);
  const talkKeys = { pressed: () => {}, released: () => {}, reset: () => {} };
  const ops = { applyCaptureGate: (a: Runtime) => gate.apply(a), send: () => {}, diag: () => {}, talkKeys } as unknown as CommandPorts;
  return { state, calls, active, gate, run: (m: HostToVoiceInput) => dispatchVoiceCommand(state, active, m, ops) };
}

test('a toggle after the three-minute cutoff starts a fresh request and keeps the call', () => {
  let t = 0;
  const { state, calls, gate, run } = withGate(() => t);
  run(TOGGLE);
  t = MAX_SPOKEN_REQUEST_MS;
  gate.check();
  assert.equal(state.handsfreeLocked, false);
  calls.length = 0;
  run(TOGGLE);
  assert.equal(state.handsfreeLocked, true);
  assert.deepEqual(calls, ['muted:false', 'micOpened']);
  assert.ok(!calls.includes('endCall'), 'a new request never ends the call');
  t += MAX_SPOKEN_REQUEST_MS - 1;
  assert.equal(gate.check(), false, 'the fresh request has its own full window');
  gate.dispose();
});

test('a toggle before the cutoff stops capture and ends the call, and a stale timer cannot reopen it', () => {
  let t = 0;
  const { state, calls, gate, run } = withGate(() => t);
  run(TOGGLE);
  t = MAX_SPOKEN_REQUEST_MS - 1;
  run(TOGGLE);
  assert.equal(state.handsfreeLocked, false);
  assert.ok(calls.includes('endCall'));
  t = MAX_SPOKEN_REQUEST_MS * 2;
  assert.equal(gate.check(), false, 'nothing is pending after an explicit stop');
  assert.equal(state.handsfreeLocked, false);
});

test('set_voice rebinds the open conversation only when the voice changes, and empty means the default', async () => {
  const binds: unknown[][] = [];
  const state = { voiceBinding: { conversationId: 'c1', voice: 'Puck', spokenReplies: true } } as unknown as VoiceHostState;
  const ops = { bindConversation: async (...args: unknown[]) => { binds.push(args.slice(1)); } } as unknown as CommandPorts;
  const active = { cfg: { realtimeVoice: 'Puck' } } as unknown as Runtime;
  const run = (voice: string) => dispatchVoiceCommand(state, active, { t: 'set_voice', voice }, ops);
  assert.deepEqual(parseHostToVoiceInput({ t: 'set_voice', voice: 'marin' }), { t: 'set_voice', voice: 'marin' });
  assert.equal(parseHostToVoiceInput({ t: 'set_voice', voice: 3 }), null);
  await run('Puck');
  await run('  ');
  await run('cedar'); // a legacy name is the default, so nothing changes
  assert.equal(binds.length, 0);
  await run('Kore');
  assert.deepEqual(binds, [['c1', undefined, 'Kore', true]]);
});
