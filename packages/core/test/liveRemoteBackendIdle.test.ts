/**
 * A task is abandoned for silence, never for age: a coding agent may legitimately work for an hour.
 * Fail-before-fix: the timer was started once and never restarted, so every task died at the limit
 * (10 minutes) while the agent kept working, and the voice announced that it "took too long".
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RemoteBackend } from '../src/voice/live/RemoteBackend.js';
import type { BackendEvent } from '../src/voice/live/LiveCall.js';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const task = { id: 't1', request: 'x', context: [] };

async function collect(backend: RemoteBackend): Promise<BackendEvent[]> {
  const out: BackendEvent[] = [];
  for await (const event of backend.run(task, new AbortController().signal)) out.push(event);
  return out;
}

test('every report from the desktop proves the task is alive, so steady progress outlives the limit', async () => {
  const backend = new RemoteBackend(() => undefined, 80);
  const events = collect(backend);
  for (let i = 0; i < 8; i += 1) {
    await wait(40);
    backend.update('t1', { type: 'progress', text: `step ${i}` });
  }
  backend.update('t1', { type: 'done', text: 'finished' });
  const seen = await events;
  assert.equal(seen.filter((event) => event.type === 'failed').length, 0, 'not abandoned while reporting');
  assert.deepEqual(seen.at(-1), { type: 'done', text: 'finished' });
});

test('a task that goes silent for the whole limit is reported once as taking too long', async () => {
  const backend = new RemoteBackend(() => undefined, 60);
  const events = collect(backend);
  await wait(20);
  backend.update('t1', { type: 'progress', text: 'step' });
  const seen = await events;
  assert.deepEqual(seen.map((event) => event.type), ['progress', 'failed']);
});
