import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { NarrationTurn } from '../src/core/traceLogger.js';
import { SpeechScheduler } from '../src/core/speechScheduler.js';

function nt(text: string): NarrationTurn {
  return { text, refs: [], verbosity: 'standard', divergence: 0 };
}

test('speech scheduler drops stale epochs before speaking', async () => {
  const spoken: string[] = [];
  const scheduler = new SpeechScheduler({
    isCurrentEpoch: (epoch) => epoch === 2,
    speak: (turn) => {
      spoken.push(turn.text);
    },
  });

  await scheduler.enqueue(nt('old'), 1, 'direct_answer');
  await scheduler.enqueue(nt('new'), 2, 'direct_answer');

  assert.deepEqual(spoken, ['new']);
});

test('speech scheduler cancelAll aborts active speech and clears queued jobs', async () => {
  let activeSignal: AbortSignal | null = null;
  let resolveActive!: () => void;
  let queuedRan = false;
  const scheduler = new SpeechScheduler({
    isCurrentEpoch: () => true,
    speak: (turn, signal) => {
      if (turn.text === 'active') {
        activeSignal = signal;
        return new Promise<void>((resolve) => {
          resolveActive = resolve;
        });
      }
      queuedRan = true;
    },
  });

  const active = scheduler.enqueue(nt('active'), 1, 'direct_answer');
  const queued = scheduler.enqueue(nt('queued'), 1, 'direct_answer');
  await new Promise((resolve) => setImmediate(resolve));

  scheduler.cancelAll();
  assert.equal(activeSignal?.aborted, true);
  resolveActive();
  await Promise.all([active, queued]);

  assert.equal(queuedRan, false);
});

test('speech scheduler orders queued jobs by production speech kind', async () => {
  const spoken: string[] = [];
  let releaseFirst!: () => void;
  const scheduler = new SpeechScheduler({
    isCurrentEpoch: () => true,
    speak: (turn) => {
      spoken.push(turn.text);
      if (turn.text === 'first') {
        return new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
    },
  });

  // occupy the channel, then queue jobs in reverse urgency order
  const first = scheduler.enqueue(nt('first'), 1, 'narration');
  await new Promise((resolve) => setImmediate(resolve));
  const progress = scheduler.enqueue(nt('progress'), 1, 'host_progress');
  const result = scheduler.enqueue(nt('result'), 1, 'worker_result');
  const answer = scheduler.enqueue(nt('answer'), 1, 'direct_answer');
  const permission = scheduler.enqueue(nt('permission'), 1, 'permission');

  releaseFirst();
  await Promise.all([first, progress, result, permission, answer]);

  assert.deepEqual(spoken, ['first', 'permission', 'answer', 'result', 'progress']);
});

test('speech scheduler preemption follows the production matrix', async () => {
  const signals = new Map<string, AbortSignal>();
  const resolvers = new Map<string, () => void>();
  const scheduler = new SpeechScheduler({
    isCurrentEpoch: () => true,
    speak: (turn, signal) => {
      signals.set(turn.text, signal);
      return new Promise<void>((resolve) => {
        resolvers.set(turn.text, resolve);
      });
    },
  });

  const narration = scheduler.enqueue(nt('narration'), 1, 'narration');
  await new Promise((resolve) => setImmediate(resolve));
  const permission = scheduler.enqueue(nt('permission'), 1, 'permission');
  // permission outranks the running narration → abort it
  assert.equal(signals.get('narration')?.aborted, true);
  resolvers.get('narration')!();
  await narration;

  await new Promise((resolve) => setImmediate(resolve));
  // now the permission prompt is speaking; direct answers do not cut it off.
  const answer = scheduler.enqueue(nt('answer'), 1, 'direct_answer');
  assert.equal(signals.get('permission')?.aborted, false);
  const control = scheduler.enqueue(nt('control'), 1, 'user_control');
  assert.equal(signals.get('permission')?.aborted, true);
  resolvers.get('permission')!();
  await new Promise((resolve) => setImmediate(resolve));
  resolvers.get('control')!();
  await new Promise((resolve) => setImmediate(resolve));
  resolvers.get('answer')!();
  await Promise.all([permission, control, answer]);
});

test('speech scheduler runs a per-job speak override (permission prompts)', async () => {
  const viaDefault: string[] = [];
  const viaOverride: string[] = [];
  const scheduler = new SpeechScheduler({
    isCurrentEpoch: () => true,
    speak: (turn) => {
      viaDefault.push(turn.text);
    },
  });

  await scheduler.enqueue(nt('normal line'), 1, 'host_progress');
  await scheduler.enqueue(nt('prompt line'), 1, 'permission', (turn) => {
    viaOverride.push(turn.text);
  });

  assert.deepEqual(viaDefault, ['normal line']);
  assert.deepEqual(viaOverride, ['prompt line']);
});

test('speech scheduler drops stale-epoch per-job overrides too', async () => {
  let overrideRan = false;
  const scheduler = new SpeechScheduler({
    isCurrentEpoch: (epoch) => epoch === 5,
    speak: () => {},
  });

  await scheduler.enqueue(nt('stale prompt'), 4, 'permission', () => {
    overrideRan = true;
  });

  assert.equal(overrideRan, false);
});

test('speech scheduler direct answer aborts active narration', async () => {
  let narrationSignal: AbortSignal | null = null;
  let resolveNarration!: () => void;
  const spoken: string[] = [];
  const scheduler = new SpeechScheduler({
    isCurrentEpoch: () => true,
    speak: (turn, signal) => {
      spoken.push(turn.text);
      if (turn.text === 'narration') {
        narrationSignal = signal;
        return new Promise<void>((resolve) => {
          resolveNarration = resolve;
        });
      }
    },
  });

  const narration = scheduler.enqueue(nt('narration'), 1, 'narration');
  await new Promise((resolve) => setImmediate(resolve));
  const answer = scheduler.enqueue(nt('answer'), 1, 'direct_answer');

  assert.equal(narrationSignal?.aborted, true);
  resolveNarration();
  await Promise.all([narration, answer]);

  assert.deepEqual(spoken, ['narration', 'answer']);
});

test('speech scheduler replaces queued jobs with the same dedupe key', async () => {
  const spoken: string[] = [];
  let releaseActive!: () => void;
  const scheduler = new SpeechScheduler({
    isCurrentEpoch: () => true,
    speak: (turn) => {
      spoken.push(turn.text);
      if (turn.text === 'active') {
        return new Promise<void>((resolve) => {
          releaseActive = resolve;
        });
      }
    },
  });

  const active = scheduler.enqueue(nt('active'), 1, 'direct_answer');
  await new Promise((resolve) => setImmediate(resolve));
  const oldProgress = scheduler.enqueue(nt('old progress'), 1, {
    kind: 'host_progress',
    dedupeKey: 'task-1:progress',
    stalePolicy: 'replace_same_key',
  });
  const newProgress = scheduler.enqueue(nt('new progress'), 1, {
    kind: 'host_progress',
    dedupeKey: 'task-1:progress',
    stalePolicy: 'replace_same_key',
  });

  releaseActive();
  await Promise.all([active, oldProgress, newProgress]);
  assert.deepEqual(spoken, ['active', 'new progress']);
});

test('speech scheduler cooldown suppresses repeated low-value jobs', async () => {
  const spoken: string[] = [];
  let now = 1_000;
  const scheduler = new SpeechScheduler({
    isCurrentEpoch: () => true,
    now: () => now,
    speak: (turn) => {
      spoken.push(turn.text);
    },
  });

  await scheduler.enqueue(nt('first'), 1, {
    kind: 'backchannel',
    dedupeKey: 'host:backchannel',
    cooldownMs: 500,
  });
  now += 100;
  await scheduler.enqueue(nt('suppressed'), 1, {
    kind: 'backchannel',
    dedupeKey: 'host:backchannel',
    cooldownMs: 500,
  });
  now += 500;
  await scheduler.enqueue(nt('after cooldown'), 1, {
    kind: 'backchannel',
    dedupeKey: 'host:backchannel',
    cooldownMs: 500,
  });

  assert.deepEqual(spoken, ['first', 'after cooldown']);
});

test('speech scheduler can keep terminal worker speech across a stale epoch', async () => {
  const spoken: string[] = [];
  const scheduler = new SpeechScheduler({
    isCurrentEpoch: (epoch) => epoch === 7,
    speak: (turn) => {
      spoken.push(turn.text);
    },
  });

  await scheduler.enqueue(nt('stale progress'), 6, {
    kind: 'host_progress',
    stalePolicy: 'keep_if_terminal',
  });
  await scheduler.enqueue(nt('stale result'), 6, {
    kind: 'worker_result',
    stalePolicy: 'keep_if_terminal',
  });

  assert.deepEqual(spoken, ['stale result']);
});

test('speech scheduler whenIdle waits for active and queued speech', async () => {
  const spoken: string[] = [];
  const resolvers = new Map<string, () => void>();
  const scheduler = new SpeechScheduler({
    isCurrentEpoch: () => true,
    speak: (turn) => {
      spoken.push(turn.text);
      return new Promise<void>((resolve) => {
        resolvers.set(turn.text, resolve);
      });
    },
  });

  const first = scheduler.enqueue(nt('first'), 1, 'direct_answer');
  const second = scheduler.enqueue(nt('second'), 1, 'direct_answer');
  await new Promise((resolve) => setImmediate(resolve));

  let idle = false;
  const idlePromise = scheduler.whenIdle().then(() => {
    idle = true;
  });

  assert.equal(idle, false);
  resolvers.get('first')!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(idle, false);

  resolvers.get('second')!();
  await Promise.all([first, second, idlePromise]);
  assert.equal(idle, true);
  assert.deepEqual(spoken, ['first', 'second']);
});
