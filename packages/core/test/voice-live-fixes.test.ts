/**
 * Regression tests for Live voice session muting, playback floor grace, connect timeout, and dial cancellation.
 */
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { test } from 'node:test';
import { LiveSession } from '../src/voice/live/LiveSession.js';
import { Playback } from '../src/voice/live/Playback.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';
import { controlFrames, FakeEngine, pcm, setup, tick } from './support/liveHarness.js';

test('LiveVoiceInput mutes uplink once on micClosed without comma-pause churn and unmutes once on micOpened', async () => {
  const connection = new EventEmitter();
  const { input, engine, board } = setup({ onSessionStarted: () => connection.emit('started') });
  const started = once(connection, 'started', { signal: AbortSignal.timeout(5_000) });
  input.micOpened(false);
  await started;
  const socket = board.sockets[0]!;

  engine.speechStart();
  input.micClosed();
  socket.emit({ type: 'session.output_audio.delta', delta: pcm(9000, 100).toString('base64') });
  assert.equal(engine.played.length, 1, 'hands-free floor was released by micClosed');

  // Comma pause (>600ms) while mic remains closed must not emit unmute/mute churn:
  await tick(650);
  socket.emit({ type: 'session.output_audio.delta', delta: pcm(9000, 100).toString('base64') });
  const muteEvents = controlFrames(socket).filter((f) => String(f.type).startsWith('session.input_audio.'));
  assert.deepEqual(muteEvents.map((f) => f.type), ['session.input_audio.mute']);

  // Re-opening mic unmutes session once:
  input.micOpened(true);
  const afterOpen = controlFrames(socket).filter((f) => String(f.type).startsWith('session.input_audio.'));
  assert.deepEqual(afterOpen.map((f) => f.type), ['session.input_audio.mute', 'session.input_audio.unmute']);
  await input.stop();
});

test('endCall cancels an in-flight dial before session is assigned', async () => {
  const socket = new FakeRealtimeSocket();
  const rawSend = socket.send.bind(socket);
  socket.send = (data: string) => {
    rawSend(data);
    if (JSON.parse(data).type === 'session.close') {
      socket.emit({ type: 'session.closed', reason: 'close_requested', usage: { seconds: 0 } });
    }
  };
  let dials = 0;
  const { input, events } = setup({
    socketFactory: () => {
      dials += 1;
      return socket;
    },
  });
  input.micOpened(true);
  await tick(5);
  assert.equal(dials, 1);

  // Cancel while connect() is still waiting for session.started
  await input.endCall();
  socket.open();
  socket.emit({ type: 'session.started', session: { id: 'live_late' } });
  await tick(20);

  assert.equal(socket.closed, true, 'the late-starting socket is closed immediately');
  assert.deepEqual(events.filter((e) => e.startsWith('started:')), []);
  await input.stop();
});

test('Playback.releaseFloor opens immediately when no voice was recently audible, and waits for floorGraceMs when it was', async () => {
  const engine = new FakeEngine();
  let opened = 0;
  const playback = new Playback({
    substrate: engine,
    onSpeaking: () => undefined,
    lines: { voiceStarted: () => undefined, voiceStopped: () => undefined, interrupted: () => undefined },
    touch: () => undefined,
    onOpen: () => { opened += 1; },
    floorGraceMs: 80,
  });

  // Normal turn: assistant was silent when user pressed PTT
  playback.takeFloor();
  assert.equal(playback.open, false);
  playback.releaseFloor();
  assert.equal(playback.open, true, 'opens immediately without 600ms dead window');
  assert.equal(opened, 1);

  // Interrupted turn: assistant was audible when user pressed PTT
  playback.voice(pcm(8000, 100));
  playback.takeFloor();
  playback.releaseFloor();
  assert.equal(playback.open, false, 'waits for floorGraceMs after interrupting audible voice');
  await tick(100);
  assert.equal(playback.open, true);
  assert.equal(opened, 2);
  playback.silence();
});

test('LiveSession.connect times out and closes the socket when the handshake stalls', { timeout: 500 }, async () => {
  const socket = new FakeRealtimeSocket();
  const session = new LiveSession({
    url: 'wss://voice.test/live',
    instructions: 'be brief',
    voice: 'marin',
    authorization: async () => 'token',
    socketFactory: () => socket,
    connectTimeoutMs: 30,
  });
  await assert.rejects(session.connect({}), /took too long to start/);
  assert.equal(session.state, 'error');
  assert.equal(socket.closed, true);
});
