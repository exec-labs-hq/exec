import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { defaultConfig, voiceConfig } from '../src/config.js';
import { TraceLogger } from '../src/core/traceLogger.js';
import { VoxSession, type SessionHooks } from '../src/core/voxSession.js';
import type { SessionClient } from '../src/protocol/client.js';
import type { SpeechScheduler } from '../src/core/speechScheduler.js';

/** The kernel-facing confirm seam + speech internals, reached past `private`
 * for testing only (tsx runs untyped; `private` is compile-time). */
type ConfirmSeam = {
  handleConfirm(req: {
    id: string;
    name: string;
    action: string;
    command: string;
  }): Promise<boolean>;
  speech: SpeechScheduler;
};

function makeSession(hooks: SessionHooks): VoxSession {
  const dir = mkdtempSync(join(tmpdir(), 'vox-session-'));
  const cfg = defaultConfig();
  cfg.narrator = 'template';
  const logger = new TraceLogger(join(dir, 'trace.jsonl'), {
    sessionId: 'test',
    brain: cfg.brain,
    voiceConfig: voiceConfig(cfg),
  });
  return new VoxSession(cfg, logger, hooks);
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const req = { id: 't1', name: 'bash', action: 'bash', command: 'rm -rf ./tmp' };

test('snapshot carries the resolved brain model for clients', () => {
  const session = makeSession({});
  const client: SessionClient = session; // VoxSession implements the client seam
  assert.equal(typeof client.snapshot().model, 'string');
  assert.ok(client.snapshot().model.length > 0);
  assert.equal(client.snapshot().model, session.kernel.context.model);
});

test('noteTtsTtfa keeps only the first report (time until vox became audible)', () => {
  const session = makeSession({});
  session.noteTtsTtfa(180);
  session.noteTtsTtfa(20); // later, faster chunks must not overwrite the first
  assert.equal((session as unknown as { ttsTtfaMs: number }).ttsTtfaMs, 180);
});

test('permission prompt finishes speaking before the session enters awaiting', async () => {
  const order: string[] = [];
  let releasePrompt!: () => void;
  const session = makeSession({
    onPermissionPrompt: () => {
      order.push('prompt-start');
      return new Promise<void>((resolve) => (releasePrompt = resolve));
    },
  });

  const confirm = (session as unknown as ConfirmSeam).handleConfirm(req);
  await tick();
  assert.deepEqual(order, ['prompt-start']);
  assert.notEqual(session.snapshot().state, 'awaiting'); // still speaking the prompt

  releasePrompt();
  await tick();
  await tick();
  assert.equal(session.snapshot().state, 'awaiting');
  assert.deepEqual(session.snapshot().permission, { action: 'bash', command: 'rm -rf ./tmp' });

  session.respondPermission(true);
  assert.equal(await confirm, true);
  assert.equal(session.snapshot().state, 'acting');
  assert.equal(session.snapshot().permission, null);
});

test('permission prompt queues behind the in-flight answer chunk', async () => {
  let promptSpoken = false;
  let releaseAnswer!: () => void;
  const session = makeSession({
    onNarration: () => new Promise<void>((resolve) => (releaseAnswer = resolve)),
    onPermissionPrompt: () => {
      promptSpoken = true;
    },
  });
  const seam = session as unknown as ConfirmSeam;

  // occupy the speech channel: an answer chunk is mid-TTS (epoch 0 = current)
  const answer = seam.speech.enqueue(
    { text: 'the answer', refs: [], verbosity: 'standard', divergence: 0, epoch: 0 },
    0,
    'answer',
  );
  await tick();

  const confirm = seam.handleConfirm(req);
  await tick();
  assert.equal(promptSpoken, false); // permission never talks over the answer

  releaseAnswer();
  await tick();
  await tick();
  assert.equal(promptSpoken, true); // spoken once the channel freed up
  assert.equal(session.snapshot().state, 'awaiting');

  session.respondPermission(false);
  assert.equal(await confirm, false);
  await answer;
});

test('barge-in drops a queued permission prompt and denies without wedging', async () => {
  let promptSpoken = false;
  let releaseAnswer!: () => void;
  const session = makeSession({
    onNarration: () => new Promise<void>((resolve) => (releaseAnswer = resolve)),
    onPermissionPrompt: () => {
      promptSpoken = true;
    },
  });
  const seam = session as unknown as ConfirmSeam;

  const answer = seam.speech.enqueue(
    { text: 'the answer', refs: [], verbosity: 'standard', divergence: 0, epoch: 0 },
    0,
    'answer',
  );
  await tick();
  const confirm = seam.handleConfirm(req);
  await tick();

  await session.interrupt('stop'); // epoch bump + cancelAll while the prompt is queued
  releaseAnswer();

  assert.equal(await confirm, false); // denied — nothing left waiting on `awaiting`
  assert.equal(promptSpoken, false); // the prompt never spoke over the barge-in
  assert.notEqual(session.snapshot().state, 'awaiting');
  await answer;
});

// --- meeting assist passthrough (feature spec T13) ---------------------------

test('VoxSession meeting-assist methods pass through to kernel.meetingAssist', async () => {
  const session = makeSession({});
  assert.equal(session.meetingAssistActive, false);

  session.startMeetingAssist();
  assert.equal(session.meetingAssistActive, true);

  session.ingestMeetingPhrase('the customer asked about export controls policy today');
  const context = await session.meetingContext();
  assert.deepEqual(context, []); // default NullMemoryClient — no hits, but no throw either

  session.commitMeetingNote('Customer asked for export controls documentation');

  session.stopMeetingAssist();
  assert.equal(session.meetingAssistActive, false);
});
