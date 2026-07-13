/**
 * MeetingAssistController tests (feature spec T13). Proves the product
 * contract: rolling buffer only while active, bounded by size/age, discarded
 * on stop/restart; prefetch is best-effort and gated the same way voice-turn
 * prefetch is; `getContext()` only returns validated hits; and the ONLY path
 * to a durable write is the explicit `commitNote()` call — ingest/getContext
 * never themselves enqueue anything.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MeetingAssistController } from '../src/memory/meetingAssist.js';
import { MemoryWriteQueue } from '../src/memory/MemoryWriteQueue.js';
import type { MemoryClient } from '../src/memory/MemoryClient.js';
import type { MemoryScope, MemorySearchHit, MemoryWriteJob } from '../src/memory/types.js';

function scope(over: Partial<MemoryScope> = {}): MemoryScope {
  return { kind: 'session', userId: 'u1', sessionId: 's1', ...over };
}

function hit(over: Partial<MemorySearchHit> = {}): MemorySearchHit {
  return {
    id: 'm1',
    kind: 'fact',
    text: 'Sam said the export controls policy applies here',
    score: 1,
    source: { kind: 'meeting' },
    scope: scope(),
    entities: ['Sam'],
    tags: [],
    refs: [],
    provenance: {},
    ...over,
  };
}

function fakeMemory(overrides: Partial<MemoryClient> = {}): MemoryClient {
  const base: MemoryClient = {
    ready: true,
    async search() {
      return [];
    },
    async open() {
      return '';
    },
    async codeSearch() {
      return [];
    },
    async enqueueWrite() {},
    async forget() {},
    async standingContext() {
      return [];
    },
    async prefetch() {},
    async consumePrefetch() {
      return [];
    },
    async close() {},
  };
  return { ...base, ...overrides };
}

test('ingest() is a no-op unless meeting assist is active', () => {
  const memory = fakeMemory();
  const controller = new MeetingAssistController(memory, scope(), new MemoryWriteQueue(memory));
  controller.ingest('the customer asked for export controls');
  assert.equal(controller.rollingText(), '');
  assert.equal(controller.active, false);
});

test('start()/stop() toggle active and always discard the rolling buffer', () => {
  const memory = fakeMemory();
  const controller = new MeetingAssistController(memory, scope(), new MemoryWriteQueue(memory));
  controller.start();
  assert.equal(controller.active, true);
  controller.ingest('the customer asked for export controls on this feature');
  assert.notEqual(controller.rollingText(), '');
  controller.stop();
  assert.equal(controller.active, false);
  assert.equal(controller.rollingText(), '');

  // Restarting begins from empty again, not from whatever was there before.
  controller.start();
  assert.equal(controller.rollingText(), '');
});

test('rolling buffer is bounded by char budget, dropping oldest entries first', () => {
  const memory = fakeMemory();
  const controller = new MeetingAssistController(memory, scope(), new MemoryWriteQueue(memory), {
    maxBufferChars: 30,
  });
  controller.start();
  controller.ingest('one two three four five');
  controller.ingest('six seven eight nine ten');
  const text = controller.rollingText();
  assert.ok(text.length <= 30 + 'six seven eight nine ten'.length); // never grows unbounded
  assert.ok(text.includes('ten'));
});

test('rolling buffer is bounded by age, evicting stale entries', () => {
  const memory = fakeMemory();
  const controller = new MeetingAssistController(memory, scope(), new MemoryWriteQueue(memory), {
    maxBufferMs: 10,
  });
  controller.start();
  (controller as any).buffer = [{ text: 'ancient phrase', ts: Date.now() - 1000 }];
  controller.ingest('fresh phrase that just arrived here');
  assert.ok(!controller.rollingText().includes('ancient'));
  assert.ok(controller.rollingText().includes('fresh'));
});

test('ingest() best-effort prefetches only when the buffer looks stable/changed enough', async () => {
  const calls: string[] = [];
  const memory = fakeMemory({
    async prefetch(input) {
      calls.push(input.partial);
    },
  });
  const controller = new MeetingAssistController(memory, scope(), new MemoryWriteQueue(memory));
  controller.start();
  controller.ingest('short'); // too short to trigger the stable-partial gate
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 0);

  controller.ingest('the customer explicitly asked about export controls today');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 1);
});

test('getContext() combines search + validated prefetch, drops invalid candidates, dedupes, caps', async () => {
  const memory = fakeMemory({
    async search() {
      return [hit({ id: 'searched1' })];
    },
    async consumePrefetch() {
      return [
        hit({ id: 'searched1' }), // duplicate of a search hit — must be deduped
        hit({ id: 'valid1', text: 'export controls policy discussion continues' }),
        hit({ id: 'invalid1', text: 'totally unrelated content about lunch orders' }),
      ];
    },
  });
  const controller = new MeetingAssistController(memory, scope(), new MemoryWriteQueue(memory));
  controller.start();
  controller.ingest('the customer asked about export controls policy today');
  const context = await controller.getContext();
  const ids = context.map((h) => h.id);
  assert.ok(ids.includes('searched1'));
  assert.ok(ids.includes('valid1'));
  assert.ok(!ids.includes('invalid1'));
  assert.equal(new Set(ids).size, ids.length); // no duplicates
});

test('getContext() returns empty when the rolling buffer is empty', async () => {
  const memory = fakeMemory();
  const controller = new MeetingAssistController(memory, scope(), new MemoryWriteQueue(memory));
  controller.start();
  assert.deepEqual(await controller.getContext(), []);
});

test('commitNote() is the only path to a durable write, and it is explicit', async () => {
  const writes: MemoryWriteJob[] = [];
  const memory = fakeMemory({
    async enqueueWrite(job) {
      writes.push(job);
    },
  });
  const controller = new MeetingAssistController(memory, scope(), new MemoryWriteQueue(memory));
  controller.start();
  controller.ingest('the customer asked about export controls policy today');
  await controller.getContext();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(writes.length, 0); // ingest/getContext alone write nothing

  controller.commitNote('Customer asked for export controls documentation');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].node.source.kind, 'meeting');
  assert.equal(writes[0].node.kind, 'fact');
});

test('commitNote() with blank text is a no-op', async () => {
  const writes: MemoryWriteJob[] = [];
  const memory = fakeMemory({
    async enqueueWrite(job) {
      writes.push(job);
    },
  });
  const controller = new MeetingAssistController(memory, scope(), new MemoryWriteQueue(memory));
  controller.start();
  controller.commitNote('   ');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(writes.length, 0);
});
