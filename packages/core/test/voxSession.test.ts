import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { defaultConfig, voiceConfig } from '../src/config.js';
import {
  makeEvent,
  SeqCounter,
  toolCall,
  toolResult,
  type EventType,
  type Phase,
} from '../src/core/events.js';
import { TraceLogger } from '../src/core/traceLogger.js';
import { VoxSession, type SessionHooks } from '../src/core/voxSession.js';
import type { SessionClient } from '../src/protocol/client.js';
import type { SpeechScheduler } from '../src/core/speechScheduler.js';
import type {
  ChatRequest,
  ModelInfo,
  Provider,
  ProviderEvent,
} from '../src/providers/Provider.js';
import { LIVE_HOST_ANSWER_SYSTEM_PROMPT } from '../src/prompts/index.js';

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
  const dir = mkdtempSync(join(tmpdir(), 'exec-session-'));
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
async function until(cond: () => boolean, timeoutMs = 500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}
const req = {
  id: 't1',
  name: 'bash',
  action: 'bash',
  command: 'rm -rf ./tmp',
  risk: 'irreversible' as const,
};

test('snapshot carries the resolved brain model for clients', () => {
  const session = makeSession({});
  const client: SessionClient = session; // VoxSession implements the client seam
  assert.equal(typeof client.snapshot().model, 'string');
  assert.ok(client.snapshot().model.length > 0);
  assert.equal(client.snapshot().model, session.kernel.context.model);
});

test('live sessions do not use EventBus narration as a speech source', async () => {
  let spoken = 0;
  const session = makeSession({
    onNarration: () => {
      spoken += 1;
    },
  });
  await session.start();

  const seq = new SeqCounter();
  const event = (type: EventType, payload: Record<string, unknown>, phase: Phase = 'confirmed') =>
    makeEvent({
      type,
      payload,
      sessionId: session.kernel.sessionId,
      turnId: 1,
      seq: seq.next(),
      brain: 't',
      phase,
      meta: { epoch: 0 },
    });
  session.kernel.bus.emit(event('turn_start', {}));
  session.kernel.bus.emit(event('tool_call', toolCall('bash', { command: 'ls' }, 't1'), 'intent'));
  session.kernel.bus.emit(event('tool_result', toolResult('t1', true, 'listed files')));
  session.kernel.bus.emit(event('turn_end', {}));

  await new Promise((resolve) => setTimeout(resolve, 50));
  await session.stop();
  assert.equal(spoken, 0);
});

test('live host greetings use the direct-answer prompt instead of canned speech', async () => {
  const spoken: string[] = [];
  const calls: ChatRequest[] = [];
  const session = makeSession({
    onNarration: (nt) => {
      spoken.push(nt.text);
    },
  });
  const fakeProvider: Provider = {
    id: session.snapshot().brain,
    async listModels(): Promise<ModelInfo[]> {
      return [];
    },
    async validateKey(): Promise<boolean> {
      return true;
    },
    async *stream(req: ChatRequest): AsyncIterable<ProviderEvent> {
      calls.push(req);
      yield {
        kind: 'text',
        text: "Hi, I'm doing well. What would you like to work on?",
      };
    },
  };
  session.kernel.providers.register(fakeProvider);

  await session.handleLiveUtterance('hi how are you doing?');
  await until(() => spoken.length > 0);

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.system, LIVE_HOST_ANSWER_SYSTEM_PROMPT);
  assert.equal(spoken[0], "Hi, I'm doing well. What would you like to work on?");
  assert.notEqual(spoken[0], 'Hey, I am here.');
});

test('noteTtsTtfa keeps only the first report (time until exec became audible)', () => {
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
  assert.deepEqual(session.snapshot().permission, {
    action: 'bash',
    command: 'rm -rf ./tmp',
    toolCallId: 't1',
    risk: 'irreversible',
  });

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
    'direct_answer',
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
    'direct_answer',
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
