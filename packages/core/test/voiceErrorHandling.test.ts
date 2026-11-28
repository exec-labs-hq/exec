import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifyVoiceFailure,
  VOICE_AUTH_MESSAGE,
  VOICE_BUSY_MESSAGE,
  VOICE_DEFAULT_UNAVAILABLE,
  VOICE_DROPPED_MESSAGE,
  VOICE_OFFLINE_MESSAGE,
  VOICE_TIMEOUT_MESSAGE,
} from '../src/voice/live/voiceErrorCopy.js';
import { VoiceFailureLatch } from '../src/voice-input/failureState.js';
import { dispatchVoiceCommand } from '../src/voice-input/hostCommands.js';
import { VoiceInputSession } from '../src/voice-input/session.js';
import { FakeHost } from '../src/voice/fakeHost.js';
import { setup, tick } from './support/liveHarness.js';

test('classifyVoiceFailure maps network, timeout, auth, busy, and drop causes into clean user copy', () => {
  assert.equal(classifyVoiceFailure(new Error('getaddrinfo ENOTFOUND api.exec.app')), VOICE_OFFLINE_MESSAGE);
  assert.equal(classifyVoiceFailure(new Error('connect ECONNREFUSED 127.0.0.1:8080')), VOICE_OFFLINE_MESSAGE);
  assert.equal(classifyVoiceFailure(new Error('The voice service took too long to start.')), VOICE_TIMEOUT_MESSAGE);
  assert.equal(classifyVoiceFailure(new Error('auth_refresh_timeout')), VOICE_AUTH_MESSAGE);
  assert.equal(classifyVoiceFailure(new Error('signed_out')), VOICE_AUTH_MESSAGE);
  assert.equal(classifyVoiceFailure({ code: 'voice_busy', message: '429 Too Many Requests' }), VOICE_BUSY_MESSAGE);
  assert.equal(classifyVoiceFailure('connection_lost'), VOICE_DROPPED_MESSAGE);
  assert.equal(classifyVoiceFailure(new Error('unexpected 500')), VOICE_DEFAULT_UNAVAILABLE);

  for (const copy of [
    VOICE_OFFLINE_MESSAGE,
    VOICE_TIMEOUT_MESSAGE,
    VOICE_AUTH_MESSAGE,
    VOICE_BUSY_MESSAGE,
    VOICE_DROPPED_MESSAGE,
    VOICE_DEFAULT_UNAVAILABLE,
  ]) {
    assert.equal(copy.includes('\u2014'), false, 'must never contain em-dash');
    assert.equal(/\b(?:sidecar|local service|handshake|transport|rejected|bridge|IPC)\b/i.test(copy), false);
  }
});

test('VoiceFailureLatch closes capture and prevents trailing ptt_stop from clobbering latched error', () => {
  const latch = new VoiceFailureLatch();
  const state = {
    voiceSession: null,
    liveInput: null,
    liveSpeaking: true,
    liveThinking: true,
    liveCallUp: false,
    captureWasOpen: true,
    voiceBinding: { conversationId: 'c1', model: 'gemini-3.8-live', voice: 'Puck', spokenReplies: true },
    voiceSessionGeneration: 1,
    pttHeld: true,
    handsfreeLocked: true,
    voiceMuted: false,
    shuttingDown: false,
  };
  const published: Array<string | null> = [];
  let gateApplied = 0;
  let released = 0;

  latch.trip(VOICE_OFFLINE_MESSAGE, state, {} as never, {
    resetTalkKeys: () => undefined,
    applyCaptureGate: (_active, publish) => {
      gateApplied += 1;
      assert.equal(publish, false);
    },
    disposeCaptureGate: () => undefined,
    publishSnapshot: (err) => published.push(err),
  });

  assert.equal(state.pttHeld, false);
  assert.equal(state.handsfreeLocked, false);
  assert.equal(state.liveSpeaking, false);
  assert.equal(state.liveThinking, false);
  assert.equal(gateApplied, 1);
  assert.deepEqual(published, [VOICE_OFFLINE_MESSAGE]);

  // User releases Option key 300ms after failure: must NOT re-apply gate or clear error.
  dispatchVoiceCommand(state, {} as never, { t: 'ptt_stop' }, {
    bindConversation: async () => undefined,
    clearBinding: async () => undefined,
    applyCaptureGate: () => {
      gateApplied += 1;
      published.push('idle');
    },
    clearFailure: () => latch.clear(),
    shutdown: async () => undefined,
    send: () => undefined,
    diag: () => undefined,
    talkKeys: { pressed: () => undefined, released: () => { released += 1; }, reset: () => undefined },
    wake: { setEnabled: () => undefined },
    dictation: { start: () => undefined, stop: () => undefined, cancel: () => undefined, retry: () => undefined },
  });

  assert.equal(released, 1);
  assert.equal(gateApplied, 1, 'ptt_stop after failure must not publish an idle snapshot');
  assert.equal(latch.active, VOICE_OFFLINE_MESSAGE);
});

test('LiveVoiceInput surfaces classified offline reason and reports mid-call drop when mic is closed', async () => {
  const reasons: Array<string | undefined> = [];
  const { input, events } = setup({
    socketFactory: () => {
      throw new Error('getaddrinfo ENOTFOUND api.example');
    },
    onUnavailable: (reason) => {
      events.push('unavailable');
      reasons.push(reason);
    },
  });
  input.micOpened();
  await tick(30);
  assert.deepEqual(reasons, [VOICE_OFFLINE_MESSAGE]);
  await input.stop();

  const dropReasons: Array<string | undefined> = [];
  const second = setup({
    onUnavailable: (reason) => {
      dropReasons.push(reason);
    },
  });
  second.input.micOpened();
  await tick(30);
  second.input.micClosed();
  second.board.sockets[0]!.close();
  await tick(40);
  assert.equal(second.board.dials(), 1);
  assert.deepEqual(dropReasons, [VOICE_DROPPED_MESSAGE]);
  await second.input.stop();
});

test('VoiceInputSession bounds rapid post-open upstream drops instead of looping forever', async () => {
  let hostsCreated = 0;
  let unavailableCount = 0;
  let triggerDrop: () => void = () => undefined;
  let clock = 1_000;

  const session = new VoiceInputSession({
    substrate: {
      onFrame: () => () => undefined,
      onSpeechStart: () => () => undefined,
      play: () => undefined,
      flush: () => undefined,
    },
    config: {
      model: 'gemini-3.8-live',
      voice: 'Puck',
      turnDetection: 'server_vad',
      noiseReduction: 'near_field',
      instructions: '',
      surface: 'console',
    },
    makeHost: () => {
      hostsCreated += 1;
      const host = new FakeHost();
      const origConnect = host.connect.bind(host);
      host.connect = async (handlers) => {
        await origConnect(handlers);
        triggerDrop = () => handlers.onStateChange?.('error');
        if (hostsCreated > 1) {
          setTimeout(() => handlers.onStateChange?.('error'), 5);
        }
      };
      return host;
    },
    onSessionStarted: () => undefined,
    onSessionEnded: () => undefined,
    onTranscript: () => undefined,
    onUnavailable: () => { unavailableCount += 1; },
    newId: () => `s_${hostsCreated}`,
    now: () => { clock += 50; return clock; },
  });

  await session.start();
  // Trigger initial drop; subsequent rollovers open then error within 50ms (<2s stability window).
  triggerDrop();
  await tick(1_200);
  assert.equal(unavailableCount, 1, 'rapid post-open errors must hit maxRecoveryFailures and report unavailable');
  assert.equal(hostsCreated <= 4, true, `expected bounded reconnects, got ${hostsCreated}`);
  await session.stop();
});
