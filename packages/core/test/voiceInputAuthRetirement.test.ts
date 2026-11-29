import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { VoxAccessTokenHolder } from '../src/voice-input/accessToken.js';
import { attachHostInput } from '../src/voice-input/hostInput.js';
import type { Runtime } from '../src/voice-input/hostTypes.js';
import type { HostToVoiceInput } from '../src/voice-input/protocol.js';
import { retireAuthentication } from '../src/voice-input/hostAuthentication.js';
import type { VoiceHostState } from '../src/voice-input/hostTypes.js';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test('auth clear retires the old call before replacement-account commands are admitted', async () => {
  const source = new PassThrough();
  const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
  Object.defineProperty(process, 'stdin', { configurable: true, value: source });
  let retired!: () => void;
  const closing = new Promise<void>((resolve) => { retired = resolve; });
  const delivered: HostToVoiceInput[] = [];
  const events: string[] = [];
  const active = {} as Runtime;
  const ports = {
    accessToken: new VoxAccessTokenHolder(() => undefined),
    getRuntime: () => active,
    dispatch: (_active: Runtime, message: HostToVoiceInput) => { delivered.push(message); },
    shutdown: async () => undefined,
    fatal: (message: string) => assert.fail(message),
    diag: () => undefined,
    clearAuthentication: () => { events.push('retiring'); return closing; },
  };
  try {
    attachHostInput(ports);
    source.write('{"t":"auth_cleared"}\n');
    source.write('{"t":"bind_conversation","conversation_id":"replacement","spoken_replies":true}\n');
    await tick();
    assert.deepEqual(events, ['retiring']);
    assert.equal(delivered.length, 0, 'a replacement cannot overtake the old call closing');
    retired();
    await tick();
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0]?.t, 'bind_conversation');
  } finally {
    retired();
    source.end();
    Object.defineProperty(process, 'stdin', stdin);
  }
});

test('retirement synchronously closes capture, clears the binding and waits for both voice paths', async () => {
  const events: string[] = [];
  let close!: () => void;
  const closing = new Promise<void>((resolve) => { close = resolve; });
  const state = {
    voiceSessionGeneration: 4, pttHeld: true, handsfreeLocked: true, voiceMuted: false,
    captureWasOpen: true, liveSpeaking: true, liveCallUp: true, voiceBinding: { conversationId: 'old' },
    voiceSession: { stop: () => { events.push('dictation stopped'); return closing; } },
    liveInput: { micClosed: () => events.push('mic closed'), stop: () => { events.push('live stopped'); return closing; } },
  } as unknown as VoiceHostState;
  const active = {
    engine: { config: ({ muted }: { muted: boolean }) => events.push(`muted ${muted}`) },
    substrate: { flush: () => events.push('flushed') },
  } as unknown as Runtime;
  let finished = false;
  const retirement = retireAuthentication(state, active, () => events.push('snapshot')).then(() => { finished = true; });
  assert.equal(state.voiceSessionGeneration, 5);
  assert.equal(state.voiceBinding, null);
  assert.equal(state.liveInput, null);
  assert.equal(state.voiceSession, null);
  assert.equal(state.voiceMuted, true);
  assert.equal(state.pttHeld || state.handsfreeLocked || state.liveCallUp || state.liveSpeaking, false);
  assert.deepEqual(events, ['muted true', 'flushed', 'mic closed', 'snapshot', 'dictation stopped', 'live stopped']);
  await tick();
  assert.equal(finished, false);
  close();
  await retirement;
});

test('native account-switch publication retires before the next authenticated dictation command', async () => {
  const source = new PassThrough();
  const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
  Object.defineProperty(process, 'stdin', { configurable: true, value: source });
  const accessToken = new VoxAccessTokenHolder();
  const active = {} as Runtime;
  const observed: string[] = [];
  let finish!: () => void;
  const retirement = new Promise<void>((resolve) => { finish = resolve; });
  try {
    attachHostInput({
      accessToken, getRuntime: () => active,
      dispatch: (_active, command) => observed.push(`${command.t}:${accessToken.get(0)?.token}`),
      shutdown: async () => undefined, fatal: (message) => assert.fail(message), diag: () => undefined,
      clearAuthentication: () => { observed.push(`retire:${accessToken.generation()}`); return retirement; },
    });
    const publish = (message: unknown) => source.write(`${JSON.stringify(message)}
`);
    const expires = Math.floor(Date.now() / 1000) + 300;
    publish({ t: 'auth_session', access_token: 'A', expires_at: expires, generation: 1 });
    publish({ t: 'dictation_start', take_id: 'A-take' });
    // publish_scoped emits this pair even for an account switch without a separate sign-out.
    publish({ t: 'auth_cleared' });
    publish({ t: 'auth_session', access_token: 'B', expires_at: expires, generation: 2 });
    publish({ t: 'dictation_start', take_id: 'B-take' });
    assert.deepEqual(observed, ['dictation_start:A', 'retire:0']);
    finish();
    await tick();
    assert.deepEqual(observed, ['dictation_start:A', 'retire:0', 'dictation_start:B']);
  } finally {
    finish();
    source.end();
    Object.defineProperty(process, 'stdin', stdin);
  }
});
