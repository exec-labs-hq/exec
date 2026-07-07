import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig } from '../src/config.js';
import { NarrationEngine } from '../src/core/narration.js';
import { NarrationSubscriber } from '../src/core/narrationSubscriber.js';
import type { NarrationTurn } from '../src/core/traceLogger.js';
import { EventBus } from '../src/kernel/EventBus.js';
import {
  makeEvent,
  SeqCounter,
  toolCall,
  toolResult,
  type CanonicalEvent,
  type EventType,
  type Phase,
} from '../src/core/events.js';

/** Counts narrate() invocations — the "API call" the stale gate must prevent. */
class CountingNarrator extends NarrationEngine {
  narrateCalls = 0;
  async narrate(): Promise<string | null> {
    this.narrateCalls += 1;
    return 'a spoken line';
  }
}

function ev(
  seq: SeqCounter,
  type: EventType,
  payload: Record<string, unknown>,
  epoch?: number,
  phase: Phase = 'confirmed',
): CanonicalEvent {
  return makeEvent({
    type,
    payload,
    sessionId: 's',
    turnId: 1,
    seq: seq.next(),
    brain: 't',
    phase,
    meta: epoch === undefined ? {} : { epoch },
  });
}

async function collect(n: NarrationEngine): Promise<NarrationTurn[]> {
  const turns: NarrationTurn[] = [];
  const it = n.spokenTurns();
  for (;;) {
    const r = await it.next();
    if (r.done) break;
    turns.push(r.value as NarrationTurn);
  }
  return turns;
}

test('narration engine drops stale-epoch steps before the narrate() call', async () => {
  const n = new CountingNarrator('standard');
  n.shouldEmit = (epoch) => epoch === undefined || epoch === 2;
  n.start();
  const seq = new SeqCounter();
  // stale step (epoch 1, pre-barge-in) — must cost zero narrate() calls
  n.push(ev(seq, 'tool_call', toolCall('bash', { command: 'ls' }, 't1'), 1, 'intent'));
  n.push(ev(seq, 'tool_result', toolResult('t1', true, 'listed files'), 1));
  // current step (epoch 2) — narrated normally
  n.push(ev(seq, 'tool_call', toolCall('bash', { command: 'pwd' }, 't2'), 2, 'intent'));
  n.push(ev(seq, 'tool_result', toolResult('t2', true, 'printed dir'), 2));
  n.flush();

  const turns = await collect(n);
  assert.equal(n.narrateCalls, 1);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].epoch, 2);
});

test('narration engine without shouldEmit narrates every step (replay/demo paths)', async () => {
  const n = new CountingNarrator('standard');
  n.start();
  const seq = new SeqCounter();
  n.push(ev(seq, 'tool_call', toolCall('bash', { command: 'ls' }, 't1'), 1, 'intent'));
  n.push(ev(seq, 'tool_result', toolResult('t1', true, 'listed files'), 1));
  n.flush();

  const turns = await collect(n);
  assert.equal(n.narrateCalls, 1);
  assert.equal(turns.length, 1);
});

test('epoch-less steps pass the VoxSession-style predicate', async () => {
  const n = new CountingNarrator('standard');
  n.shouldEmit = (epoch) => epoch === undefined || epoch === 7;
  n.start();
  const seq = new SeqCounter();
  n.push(ev(seq, 'tool_call', toolCall('bash', { command: 'ls' }, 't1'), undefined, 'intent'));
  n.push(ev(seq, 'tool_result', toolResult('t1', true, 'listed files')));
  n.flush();

  const turns = await collect(n);
  assert.equal(n.narrateCalls, 1);
  assert.equal(turns.length, 1);
});

test('narration subscriber wires the stale-epoch gate into each turn engine', async () => {
  const cfg = defaultConfig();
  cfg.narrator = 'template';

  const run = async (epoch: number): Promise<string[]> => {
    const bus = new EventBus();
    const spoken: string[] = [];
    const sub = new NarrationSubscriber(
      bus,
      cfg,
      (nt) => {
        spoken.push(nt.text);
      },
      (e) => e === undefined || e === 9, // 9 = the "current" epoch
    );
    sub.attach();
    const seq = new SeqCounter();
    bus.emit(ev(seq, 'turn_start', {}, epoch));
    bus.emit(ev(seq, 'tool_call', toolCall('bash', { command: 'ls' }, 't1'), epoch, 'intent'));
    bus.emit(ev(seq, 'tool_result', toolResult('t1', true, 'listed files'), epoch));
    bus.emit(ev(seq, 'turn_end', {}, epoch));
    await sub.whenIdle();
    sub.detach();
    return spoken;
  };

  assert.deepEqual(await run(1), []); // stale turn: fully silent
  assert.ok((await run(9)).length > 0); // current turn: narrated as before
});
