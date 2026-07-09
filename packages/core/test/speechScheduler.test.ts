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

  await scheduler.enqueue(nt('old'), 1, 'answer');
  await scheduler.enqueue(nt('new'), 2, 'answer');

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

  const active = scheduler.enqueue(nt('active'), 1, 'answer');
  const queued = scheduler.enqueue(nt('queued'), 1, 'answer');
  await new Promise((resolve) => setImmediate(resolve));

  scheduler.cancelAll();
  assert.equal(activeSignal?.aborted, true);
  resolveActive();
  await Promise.all([active, queued]);

  assert.equal(queuedRan, false);
});

test('speech scheduler speaks answer, then permission, then narration', async () => {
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

  // occupy the channel, then queue one job of each class in reverse order
  const first = scheduler.enqueue(nt('first'), 1, 'narration');
  await new Promise((resolve) => setImmediate(resolve));
  const narration = scheduler.enqueue(nt('narration'), 1, 'narration');
  const permission = scheduler.enqueue(nt('permission'), 1, 'permission');
  const answer = scheduler.enqueue(nt('answer'), 1, 'answer');

  releaseFirst();
  await Promise.all([first, narration, permission, answer]);

  assert.deepEqual(spoken, ['first', 'answer', 'permission', 'narration']);
});

test('speech scheduler preemption: permission aborts narration, answer aborts permission', async () => {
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
  // now the permission prompt is speaking; an answer must preempt it
  const answer = scheduler.enqueue(nt('answer'), 1, 'answer');
  assert.equal(signals.get('permission')?.aborted, true);
  resolvers.get('permission')!();
  await new Promise((resolve) => setImmediate(resolve));
  resolvers.get('answer')!();
  await Promise.all([permission, answer]);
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

  await scheduler.enqueue(nt('normal line'), 1, 'narration');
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

test('speech scheduler answer priority aborts active narration', async () => {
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
  const answer = scheduler.enqueue(nt('answer'), 1, 'answer');

  assert.equal(narrationSignal?.aborted, true);
  resolveNarration();
  await Promise.all([narration, answer]);

  assert.deepEqual(spoken, ['narration', 'answer']);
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

  const first = scheduler.enqueue(nt('first'), 1, 'answer');
  const second = scheduler.enqueue(nt('second'), 1, 'answer');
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
