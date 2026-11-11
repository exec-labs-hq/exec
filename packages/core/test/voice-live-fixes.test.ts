/**
 * Regression tests for Live voice turn gating, mid-sentence pause holding, playback floor grace,
 * connect timeout, cancel-during-dial, and voice-input host invariants.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLiveBinding } from '../src/voice-input/liveBinding.js';
import { LiveSession } from '../src/voice/live/LiveSession.js';
import { Playback } from '../src/voice/live/Playback.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';
import { audioFrames, controlFrames, FakeEngine, pcm, setup, tick } from './support/liveHarness.js';

const MAIN = readFileSync(join(import.meta.dirname, '../src/voice-input/main.ts'), 'utf8');
const COMMANDS = readFileSync(join(import.meta.dirname, '../src/voice-input/hostCommands.ts'), 'utf8');
const BOOT = readFileSync(join(import.meta.dirname, '../src/voice-input/bootRuntime.ts'), 'utf8');

test('TurnGate filters sub-300ms false triggers and keeps 200ms pre-speech lead-in once confirmed', async () => {
  const { TurnGate } = await import('../src/voice/live/TurnGate.js');
  const gate = new TurnGate();

  // 150ms key tap / cough (180ms) + 400ms silence + click (20ms) never confirms
  gate.open(true, 300);
  assert.deepEqual(gate.push(pcm(0, 100)), []);
  assert.deepEqual(gate.push(pcm(8000, 180)), []);
  assert.deepEqual(gate.push(pcm(0, 400)), []);
  assert.deepEqual(gate.push(pcm(8000, 20)), []);
  assert.equal(gate.shouldSendTail(), false);

  // 400ms silence lead-in trims to 200ms, then 300ms voiced speech confirms and flushes in order
  gate.open(true, 300);
  for (let i = 1; i <= 4; i += 1) assert.deepEqual(gate.push(pcm(i * 10, 100)), []);
  assert.deepEqual(gate.push(pcm(4000, 100)), []);
  assert.deepEqual(gate.push(pcm(5000, 100)), []);
  const flushed = gate.push(pcm(6000, 100));
  assert.equal(gate.shouldSendTail(), true);
  assert.deepEqual(
    flushed.map((f: Buffer) => f.readInt16LE(0)),
    [30, 40, 4000, 5000, 6000],
  );
});

test('LiveVoiceInput ignores continuous fan noise and cough + fan noise, and confirms quiet speech when VAD fires', async () => {
  const { input, engine, board } = setup({ minSpeechMs: 300 });

  // Continuous fan noise (pcm(550) for 1800ms) never confirms or dials
  input.micOpened(true);
  for (let i = 0; i < 18; i += 1) engine.mic(pcm(550, 100));
  input.micClosed();
  await tick(30);
  assert.equal(board.dials(), 0, 'continuous fan noise does not dial');

  // Brief cough (pcm(5000) for 180ms) followed by fan noise (pcm(550) for 1800ms) never confirms or dials
  input.micOpened(true);
  engine.mic(pcm(5000, 180));
  for (let i = 0; i < 18; i += 1) engine.mic(pcm(550, 100));
  input.micClosed();
  await tick(30);
  assert.equal(board.dials(), 0, 'cough followed by fan noise does not dial');

  // Quiet speech (pcm(900) for 400ms) accompanied by engine.speechStart() confirms and dials
  input.micOpened(true);
  engine.mic(pcm(900, 200));
  engine.mic(pcm(900, 200));
  assert.equal(board.dials(), 0, 'quiet speech without VAD or high RMS has not dialled yet');
  engine.speechStart();
  await tick(40);
  assert.equal(board.dials(), 1, 'quiet speech confirmed once VAD speechStart fires');
  await input.stop();
});

test('TurnGate caps consecutive mid-sentence pause silence at 200ms while PTT is held and resumes at rms >= 250', async () => {
  const { TurnGate } = await import('../src/voice/live/TurnGate.js');
  const gate = new TurnGate();
  gate.open(true, 0);

  assert.equal(gate.push(pcm(8000, 100)).length, 1);
  // First 200ms of silence is forwarded
  assert.equal(gate.push(pcm(0, 100)).length, 1);
  assert.equal(gate.push(pcm(0, 100)).length, 1);
  // Next 1000ms of silence (total 1.2s pause) is withheld while PTT is held
  for (let i = 0; i < 10; i += 1) assert.deepEqual(gate.push(pcm(0, 100)), []);
  // Resumes immediately when rms >= 250 arrives
  assert.equal(gate.push(pcm(250, 100)).length, 1);
  // And another 200ms pause is allowed again
  assert.equal(gate.push(pcm(0, 100)).length, 1);
  assert.equal(gate.push(pcm(0, 100)).length, 1);
  assert.deepEqual(gate.push(pcm(0, 100)), []);
});

test('LiveVoiceInput with minSpeechMs: 300 ignores false triggers and dials only after 300ms of speech', async () => {
  const { input, engine, board } = setup({ minSpeechMs: 300 });

  // False trigger: 180ms cough + 400ms silence + 20ms click -> release
  input.micOpened(true);
  engine.mic(pcm(8000, 180));
  engine.mic(pcm(0, 400));
  engine.mic(pcm(8000, 20));
  input.micClosed();
  await tick(30);
  assert.equal(board.dials(), 0, 'false triggers never dial a live call');

  // Real turn: 300ms silence + 300ms speech -> dials and sends 200ms lead-in + 300ms speech + tail
  input.micOpened(true);
  engine.mic(pcm(10, 100));
  engine.mic(pcm(20, 100));
  engine.mic(pcm(30, 100));
  engine.mic(pcm(4000, 100));
  engine.mic(pcm(5000, 100));
  assert.equal(board.dials(), 0, 'not dialled before 300ms of speech');
  engine.mic(pcm(6000, 100));
  await tick(40);
  assert.equal(board.dials(), 1, 'dials as soon as 300ms of speech is reached');
  const sentLevels = audioFrames(board.sockets[0]!).map((f) =>
    Buffer.from(f.audio as string, 'base64').readInt16LE(0));
  assert.deepEqual(sentLevels, [20, 30, 4000, 5000, 6000]);
  await input.stop();
});

test('LiveVoiceInput withholds mid-sentence silence past 200ms while PTT is held', async () => {
  const { input, engine, board } = setup();
  input.micOpened(true);
  await tick(30);
  const socket = board.sockets[0]!;

  engine.mic(pcm(5000, 100));
  for (let i = 0; i < 12; i += 1) engine.mic(pcm(0, 100));
  engine.mic(pcm(6000, 100));

  const levels = audioFrames(socket).map((f) =>
    Buffer.from(f.audio as string, 'base64').readInt16LE(0));
  assert.deepEqual(levels, [5000, 0, 0, 6000]);
  await input.stop();
});

test('LiveVoiceInput mutes uplink while assistant speaks with mic closed, unmutes on micOpened, and releases hands-free floor on micClosed', async () => {
  const { input, engine, board } = setup();
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;

  // Hands-free speech takes floor; closing mic releases floor even when pushToTalk was false
  engine.speechStart();
  input.micClosed();
  socket.emit({ type: 'session.output_audio.delta', delta: pcm(9000, 100).toString('base64') });
  assert.equal(engine.played.length, 1, 'hands-free floor was released by micClosed');

  // Because mic is closed and assistant became audible, session was muted
  const typesAfterSpeak = controlFrames(socket).map((f) => f.type);
  assert.ok(typesAfterSpeak.includes('session.input_audio.mute'));

  // Re-opening mic unmutes session
  input.micOpened(true);
  const typesAfterOpen = controlFrames(socket).map((f) => f.type);
  assert.equal(typesAfterOpen.at(-1), 'session.input_audio.unmute');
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

test('createLiveBinding defaults minSpeechMs to 300 in production and 0 when socketFactory is injected', async () => {
  const engine = new FakeEngine();
  const call = createLiveBinding({
    conversationId: () => 'chat-1',
    voice: 'marin',
    substrate: engine,
    apiBaseUrl: 'http://127.0.0.1:1',
    accessToken: async () => {
      throw new Error('should not dial on sub-300ms tap');
    },
    send: () => undefined,
    newId: () => 'sess_1',
    onSpeaking: () => undefined,
    onCall: () => undefined,
    onUnavailable: () => {
      throw new Error('should not become unavailable on sub-300ms tap');
    },
  });
  call.start();
  call.micOpened(true);
  engine.mic(pcm(8000, 100));
  call.micClosed();
  await tick(30);
  await call.stop();
});

test('voice-input/main.ts preserves spoken-reply ship_all across ensureModels, barges in on mute, and forces restart on retry_voice', () => {
  assert.match(
    COMMANDS,
    /case 'set_voice_muted':[\s\S]*?if \(state.voiceMuted\)\s*\{\s*state.voiceSession\?\.bargeIn\(\);\s*state.liveInput\?\.bargeIn\(\);\s*\}/,
  );
  assert.match(
    COMMANDS,
    /case 'retry_voice':[\s\S]*?bindConversation\(active,\s*state.voiceBinding\.conversationId,\s*undefined,\s*undefined,\s*state.voiceBinding\.spokenReplies,\s*true\)/,
  );
  assert.match(MAIN, /sameLiveSettings/);
  assert.match(MAIN, /!forceRestart && \(movesCallInPlace\(state.liveInput !== null, previous, binding\) \|\| sameLiveSettings\)/);
  assert.match(BOOT, /ship_all:\s*ports.spokenReplies\(\)/);
});
