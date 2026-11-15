import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { BackendTask } from '../src/voice/live/LiveCall.js';
import { LiveVoiceInput } from '../src/voice/live/LiveVoiceInput.js';
import { LINE_END_QUIET_MS } from '../src/voice/live/Playback.js';
import { controlFrames, FakeEngine, pcm, startTask, switchboard } from './support/liveHarness.js';

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
};

const BUSY = "The agent is still working on your last request, so I haven't sent that yet. Ask me how it's going, or say it again when it's done.";

test('repeated start_task calls for one utterance neither flood the desktop nor starve the real answer', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  t.mock.method(performance, 'now', () => Date.now());
  const engine = new FakeEngine();
  const board = switchboard();
  const handed: BackendTask[] = [];
  const diagnostics: string[] = [];
  let chatWorking = false;

  const input = new LiveVoiceInput({
    substrate: engine,
    url: 'wss://api.example/v1/voice/live',
    authorization: async () => 'exec-test-token',
    voice: 'Puck',
    socketFactory: (url) => board.factory(url),
    onSessionStarted: () => undefined,
    onSessionEnded: () => undefined,
    onRequest: (request) => {
      handed.push(request);
      if (chatWorking) {
        queueMicrotask(() => input.update(request.id, 'done', BUSY));
      } else {
        chatWorking = true;
      }
    },
    onSpeaking: () => undefined,
    onDiagnostic: (line) => diagnostics.push(line),
    onUnavailable: () => assert.fail('the fake call must connect'),
    newId: () => 'flood-session',
    tailSilenceMs: 0,
    lineEndQuietMs: LINE_END_QUIET_MS,
  });

  input.start();
  t.after(async () => {
    const stopped = input.stop();
    t.mock.timers.tick(3_005);
    await stopped;
  });

  const advance = async (ms: number): Promise<void> => {
    t.mock.timers.tick(ms);
    await settle();
  };

  input.micOpened(false);
  engine.speechStart();
  engine.mic(pcm(3_000));
  engine.speechEnd();
  await settle();
  await advance(10);

  const socket = board.sockets[0]!;

  for (let i = 1; i <= 100; i += 1) {
    startTask(socket, `call_${i}`, 'Teach me how');
    await settle();
    if (i === 55) {
      chatWorking = false;
      input.update('call_1', 'done', 'YouTube cuts each upload into short chunks.');
      await settle();
    }
    await advance(270);
  }

  assert.equal(handed.length, 1, 'only the first start_task for the utterance is handed to the conversation');
  assert.equal(
    diagnostics.filter((line) => line.includes('held_overflow')).length,
    0,
    'duplicate start_task calls must not overflow held spoken updates',
  );
  const commentary = controlFrames(socket)
    .filter((frame) => frame.type === 'session.commentary.append')
    .map((frame) => frame.content);
  assert.deepEqual(
    commentary,
    ['YouTube cuts each upload into short chunks.'],
    'duplicate start_task continuations must not perpetually renew expectVoice and block the real answer',
  );

  chatWorking = false;
  engine.speechStart();
  engine.mic(pcm(3_000));
  engine.speechEnd();
  await settle();
  startTask(socket, 'call_next_turn', 'Teach me how');
  await settle();
  assert.equal(handed.length, 2, 'a new voiced turn allows the request to be handed over again');
});
