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
