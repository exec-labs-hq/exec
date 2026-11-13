/**
 * The awaiting-reply cue: once a spoken question is sent and nothing answers it audibly for a moment,
 * the person hears that it is being worked on. Once per question, never for silence or running work.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pcm, setup, startTask, tick } from './support/liveHarness.js';
import { AWAITING_CUE_MS, TurnActivity } from '../src/voice/live/TurnActivity.js';

const CUE_MS = 20;

function withCue() {
  let cues = 0;
  const rig = setup({ awaitingCueMs: CUE_MS, onAwaitingReply: () => { cues += 1; } });
  const out = (level: number) => rig.board.sockets[0]!.emit({
    type: 'session.output_audio.delta', delta: pcm(level).toString('base64'),
  });
  return { ...rig, out, cues: () => cues };
}

async function askByKey(rig: ReturnType<typeof withCue>): Promise<void> {
  rig.input.micOpened();
  await tick(30);
  rig.engine.mic(pcm(8000));
  rig.input.micClosed();
}

test('a question sent by releasing the keys cues once when no reply is audible yet', async () => {
  const rig = withCue();
  await askByKey(rig);
  assert.equal(rig.cues(), 0, 'not at the instant of release');
  await tick(CUE_MS + 30);
  assert.equal(rig.cues(), 1);
  await tick(CUE_MS + 30);
  assert.equal(rig.cues(), 1, 'one cue per question');
  await rig.input.stop();
});

test('a reply that is already audible needs no cue', async () => {
  const rig = withCue();
  await askByKey(rig);
  rig.out(9000);
  await tick(CUE_MS + 30);
  assert.equal(rig.cues(), 0);
  await rig.input.stop();
});

test('an empty tap or a hang-up before the cue sounds nothing', async () => {
  const empty = withCue();
  empty.input.micOpened();
  await tick(30);
  empty.engine.mic(pcm(0));
  empty.input.micClosed();
  await tick(CUE_MS + 30);
  assert.equal(empty.cues(), 0);
  await empty.input.stop();

  const hung = withCue();
  await askByKey(hung);
  await hung.input.endCall();
  await tick(CUE_MS + 30);
  assert.equal(hung.cues(), 0);
  await hung.input.stop();
});

test('hands-free: a pause the person talks through is not a question, the end of it is', async () => {
  const rig = withCue();
  rig.input.micOpened(false);
  await tick(30);
  rig.engine.speechStart();
  rig.engine.mic(pcm(8000));
  rig.engine.speechEnd();
  rig.engine.speechStart();
  await tick(CUE_MS + 30);
  assert.equal(rig.cues(), 0, 'still talking');
  rig.engine.mic(pcm(8000));
  rig.engine.speechEnd();
  await tick(CUE_MS + 30);
  assert.equal(rig.cues(), 1);
  await rig.input.stop();
});

test('hands-free: a question finished in two quick breaths cues once', async () => {
  const rig = withCue();
  rig.input.micOpened(false);
  await tick(30);
  for (let breath = 0; breath < 2; breath += 1) {
    rig.engine.speechStart();
    rig.engine.mic(pcm(8000));
    rig.engine.speechEnd();
  }
  await tick(CUE_MS + 30);
  assert.equal(rig.cues(), 1);
  await rig.input.stop();
});

test('work still running after the voice spoke never cues again', async () => {
  const rig = withCue();
  await askByKey(rig);
  startTask(rig.board.sockets[0]!, 't1', 'run the tests');
  await tick(40);
  rig.out(9000);
  await tick(700);
  assert.equal(rig.cues(), 1, 'only the question itself');
  await rig.input.stop();
});

test('default awaiting threshold stays silent across normal conversational latencies and only fires on multi-second stalls', () => {
  assert.equal(AWAITING_CUE_MS >= 2_000, true);
  let cues = 0;
  const activity = new TurnActivity(() => undefined, 20_000, () => { cues += 1; }, 40);
  activity.openTurn(true);
  activity.observe(8_000);
  activity.closeTurn(true);
  activity.setAudible(true);
  assert.equal(cues, 0);
});
