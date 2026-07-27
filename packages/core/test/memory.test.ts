/**
 * TS-side memory tests: `NullMemoryClient`, `MemoryWriteQueue` bounds/drop
 * policy, prefetch gating, `ContextBuilder`, and the `memory_search`/
 * `memory_open`/`code_search` tool contracts. The real engine's own tests
 * live in `packages/memory/execm` (Rust unit + protocol-smoke tests).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig } from '../src/config.js';
import { Kernel } from '../src/kernel/Kernel.js';
import { NullMemoryClient, type MemoryClient } from '../src/memory/MemoryClient.js';
import { MemoryWriteQueue } from '../src/memory/MemoryWriteQueue.js';
import { MemoryOrchestrator } from '../src/memory/memoryOrchestrator.js';
import { ContextBuilder } from '../src/memory/contextBuilder.js';
import {
  shouldPrefetch,
  validatePrefetch,
  scopeMatches,
  lexicalEvidence,
  entityOverlap,
} from '../src/memory/prefetch.js';
import type { MemoryScope, MemorySearchHit, MemoryWriteJob } from '../src/memory/types.js';
import { extractEntities } from '../src/memory/entities.js';
import { memoryTools } from '../src/tools/memory.js';
import { codeSearchTools } from '../src/tools/codeSearch.js';
import type { Session } from '../src/kernel/types.js';
import type { ChatRequest, ModelInfo, Provider, ProviderEvent } from '../src/providers/Provider.js';

function scope(over: Partial<MemoryScope> = {}): MemoryScope {
  return { kind: 'user', userId: 'u1', ...over };
}

function hit(over: Partial<MemorySearchHit> = {}): MemorySearchHit {
  return {
    id: 'm1',
    kind: 'fact',
    text: 'Sam said payment retry policy is risky',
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

/** Build a full `MemoryClient` fake from overrides. `NullMemoryClient`'s
 * methods live on its prototype, so `{...new NullMemoryClient(), ...}` would
 * silently drop everything except `ready` — this instead gives every method
 * an explicit (overridable) no-op default. */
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

function job(id: string, priority: MemoryWriteJob['priority'] = 'normal'): MemoryWriteJob {
  return {
    id,
    priority,
    node: {
      kind: 'trace',
      text: id,
      source: { kind: 'agent' },
      scope: scope(),
      entities: [],
      tags: [],
      importance: 0,
      refs: [],
      provenance: {},
    },
  };
}

// --- entity extraction ---------------------------------------------------------

test('extractEntities pulls capitalized words and skips stopwords/duplicates', () => {
  const text = 'User: what did Sam say?\nVox: Sam said the Payment retry policy is risky';
  assert.deepEqual(extractEntities(text), ['Sam', 'Payment']);
  assert.deepEqual(extractEntities('The user is here'), []);
  assert.deepEqual(extractEntities(''), []);
});

// --- NullMemoryClient --------------------------------------------------------

test('NullMemoryClient resolves every call to an empty/no-op result', async () => {
  const client = new NullMemoryClient();
  assert.equal(client.ready, true);
  assert.deepEqual(await client.search({ query: 'x' }), []);
  assert.equal(await client.open({ ref: 'x' }), '');
  assert.deepEqual(await client.codeSearch({ query: 'x', workspaceId: 'w' }), []);
  assert.deepEqual(await client.standingContext(scope()), []);
  assert.deepEqual(await client.consumePrefetch({ finalText: 'x', epoch: 1, scope: scope() }), []);
  await client.enqueueWrite({} as MemoryWriteJob); // must not throw
  await client.forget('x');
  await client.prefetch({ partial: 'x', epoch: 1, scope: scope() });
  await client.close();
});

// --- MemoryWriteQueue ---------------------------------------------------------

test('MemoryWriteQueue enqueue is synchronous and drains in the background', async () => {
  const written: string[] = [];
  const client = fakeMemory({
    async enqueueWrite(j) {
      written.push(j.id);
    },
  });
  const queue = new MemoryWriteQueue(client);
  queue.enqueue(job('a'));
  queue.enqueue(job('b'));
  // enqueue() must return before the drain resolves — depth may briefly be
  // nonzero right after the call.
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(written, ['a', 'b']);
  assert.equal(queue.depth, 0);
});

test('MemoryWriteQueue drops low-priority jobs at capacity, never high-priority', async () => {
  let resolveFirst: (() => void) | null = null;
  const gate = new Promise<void>((r) => (resolveFirst = r));
  const written: string[] = [];
  const client = fakeMemory({
    async enqueueWrite(j) {
      if (j.id === 'blocker') await gate; // hold the drain loop open
      written.push(j.id);
    },
  });
  const dropped: string[] = [];
  const queue = new MemoryWriteQueue(client, {
    capacity: 2,
    onDrop: (j) => dropped.push(j.id),
  });
  queue.enqueue(job('blocker', 'high')); // starts draining, blocks on gate
  queue.enqueue(job('a', 'low'));
  queue.enqueue(job('b', 'low'));
  // capacity 2 already full with a,b — a new low job must drop.
  queue.enqueue(job('c', 'low'));
  assert.deepEqual(dropped, ['c']);
  // a high-priority job should evict a queued low-priority one instead of
  // itself dropping.
  queue.enqueue(job('urgent', 'high'));
  assert.ok(dropped.includes('a') || dropped.includes('b'));
  resolveFirst?.();
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(written.includes('blocker'));
  assert.ok(written.includes('urgent'));
});

test('MemoryOrchestrator writes bounded turn traces through the queue', async () => {
  const written: MemoryWriteJob[] = [];
  const client = fakeMemory({
    async enqueueWrite(j) {
      written.push(j);
    },
  });
  const orchestrator = new MemoryOrchestrator({
    client,
    scope: scope({ workspaceId: 'repo', sessionId: 's1' }),
    now: () => 42,
  });

  orchestrator.recordTurnTrace({
    userText: 'please fix auth',
    hostText: 'Got it.',
    outcome: 'completed',
    taskIds: ['task-1'],
    epoch: 7,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(written.length, 1);
  assert.equal(written[0].id, 'orchestration-42-1');
  assert.equal(written[0].priority, 'low');
  assert.equal(written[0].epoch, 7);
  assert.equal(written[0].node.kind, 'trace');
  assert.deepEqual(written[0].node.tags, ['turn', 'live_host']);
  assert.deepEqual(written[0].node.refs, ['task-1']);
});

test('MemoryOrchestrator explicit facts are high priority and redact secret-like text', async () => {
  const written: MemoryWriteJob[] = [];
  const client = fakeMemory({
    async enqueueWrite(j) {
      written.push(j);
    },
  });
  const orchestrator = new MemoryOrchestrator({ client, scope: scope(), now: () => 1 });

  orchestrator.rememberFact({
    text: 'Remember OPENAI_API_KEY=abc123 should not appear, but preferred provider is OpenAI',
    tags: ['preference'],
  });
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(written.length, 1);
  assert.equal(written[0].priority, 'high');
  assert.equal(written[0].node.kind, 'fact');
  assert.match(written[0].node.text, /\[redacted\]/);
  assert.doesNotMatch(written[0].node.text, /abc123/);
  assert.deepEqual(written[0].node.tags, ['explicit', 'preference']);
});

test('MemoryOrchestrator retrieves bounded worker memory context', async () => {
  const client = fakeMemory({
    async search(input) {
      assert.equal(input.filters?.workspaceId, 'repo');
      assert.equal(input.filters?.sessionId, 's1');
      return [
        hit({
          id: 'h1',
          kind: 'standing_context',
          text: 'A'.repeat(1_000),
          summary: 'Repo uses Live Host orchestration',
        }),
      ];
    },
  });
  const orchestrator = new MemoryOrchestrator({
    client,
    scope: scope({ workspaceId: 'repo', sessionId: 's1' }),
  });

  const hits = await orchestrator.searchForWorker({ query: 'auth orchestration' });
  const block = await orchestrator.buildWorkerMemoryContext({ query: 'auth orchestration' });

  assert.equal(hits[0].text.length, 800);
  assert.match(block, /<memory_context>/);
  assert.match(block, /Repo uses Live Host orchestration/);
});

// --- prefetch gating -----------------------------------------------------------

test('shouldPrefetch requires a stable, long-enough, changed-enough partial', () => {
  assert.equal(shouldPrefetch('', 'short'), false);
  assert.equal(shouldPrefetch('', 'a'.repeat(30)), false); // one long "word"
  assert.equal(shouldPrefetch('', 'what did sam say about the retry policy'), true);
  assert.equal(
    shouldPrefetch(
      'what did sam say about the retry policy',
      'what did sam say about the retry policy',
    ),
    false,
  );
});

test('validatePrefetch rejects candidates outside scope or without evidence', () => {
  const s = scope({ workspaceId: 'ws1' });
  const h = hit({ scope: scope({ workspaceId: 'ws1' }) });
  assert.equal(validatePrefetch(h, 'what did sam say about payment retry policy', s), true);
  assert.equal(validatePrefetch(h, 'completely unrelated words here', s), false);
  assert.equal(
    validatePrefetch(hit({ scope: scope({ workspaceId: 'ws2' }) }), 'sam payment retry', s),
    false,
  );
});

test('scopeMatches / lexicalEvidence / entityOverlap are the individual gates', () => {
  assert.equal(scopeMatches(scope({ userId: 'u1' }), scope({ userId: 'u2' })), false);
  assert.equal(lexicalEvidence('payment retry policy', 'what about the payment retry'), true);
  assert.equal(lexicalEvidence('unrelated text', 'payment retry'), false);
  assert.equal(entityOverlap(['Sam'], 'what did sam say'), true);
  assert.equal(entityOverlap([], 'what did sam say'), false);
});

// --- ContextBuilder ------------------------------------------------------------

test('ContextBuilder formats standing context + validated prefetch into one bounded block', async () => {
  const s = scope({ workspaceId: 'ws1' });
  const client = fakeMemory({
    async standingContext() {
      return [hit({ id: 'standing1', kind: 'standing_context', text: 'Workspace is a voice agent' })];
    },
    async consumePrefetch() {
      return [hit({ id: 'pre1', scope: s, text: 'payment retry policy debated Monday' })];
    },
  });
  const builder = new ContextBuilder(client);
  const block = await builder.build('what was said about payment retry policy', s, 1);
  assert.match(block, /Workspace is a voice agent/);
  assert.match(block, /payment retry policy/);
  assert.ok(block.length <= 1700);
});

test('ContextBuilder drops prefetch candidates that fail final-transcript validation', async () => {
  const s = scope();
  const client = fakeMemory({
    async consumePrefetch() {
      return [hit({ id: 'pre1', text: 'totally unrelated content about weather' })];
    },
  });
  const builder = new ContextBuilder(client);
  const block = await builder.build('payment retry policy question', s, 1);
  assert.equal(block, '');
});

test('ContextBuilder degrades to empty on a broken memory client', async () => {
  const client = fakeMemory({
    async standingContext() {
      throw new Error('engine down');
    },
  });
  const builder = new ContextBuilder(client);
  const block = await builder.build('anything', scope(), 1);
  assert.equal(block, '');
});

// --- tool contracts --------------------------------------------------------------

function sessionWith(memory: MemoryClient): Session {
  const cfg = defaultConfig();
  return {
    cwd: '.',
    config: cfg,
    approvalMode: cfg.approvalMode,
    messages: [],
    memory,
    memoryScope: scope(),
  };
}

test('memory_search tool rejects empty query and returns bounded hits otherwise', async () => {
  const tool = memoryTools.find((t) => t.name === 'memory_search')!;
  const ctx = sessionWith(
    fakeMemory({
      async search() {
        return [hit()];
      },
    }),
  );
  const bad = await tool.handler({ query: '' }, ctx);
  assert.equal(bad.ok, false);
  const good = await tool.handler({ query: 'payment retry' }, ctx);
  assert.equal(good.ok, true);
  assert.equal((good.raw as unknown[]).length, 1);
});

test('memory_search tool degrades to empty instead of throwing when memory is broken', async () => {
  const tool = memoryTools.find((t) => t.name === 'memory_search')!;
  const ctx = sessionWith(
    fakeMemory({
      async search() {
        throw new Error('engine down');
      },
    }),
  );
  const result = await tool.handler({ query: 'anything' }, ctx);
  assert.equal(result.ok, true);
  assert.deepEqual(result.raw, []);
});

test('memory_open tool clamps maxBytes to the hard cap', async () => {
  const tool = memoryTools.find((t) => t.name === 'memory_open')!;
  let sawMaxBytes = 0;
  const ctx = sessionWith(
    fakeMemory({
      async open(input) {
        sawMaxBytes = input.maxBytes ?? 0;
        return 'text';
      },
    }),
  );
  await tool.handler({ ref: 'r1', maxBytes: 999_999 }, ctx);
  assert.equal(sawMaxBytes, 65536);
});

test('code_search tool defaults workspaceId to cwd and degrades to empty on failure', async () => {
  const tool = codeSearchTools[0];
  let sawWorkspace = '';
  const ctx = sessionWith(
    fakeMemory({
      async codeSearch(input) {
        sawWorkspace = input.workspaceId;
        return [];
      },
    }),
  );
  await tool.handler({ query: 'dialogue' }, ctx);
  assert.equal(sawWorkspace, '.');

  const brokenCtx = sessionWith(
    fakeMemory({
      async codeSearch() {
        throw new Error('down');
      },
    }),
  );
  const result = await tool.handler({ query: 'dialogue' }, brokenCtx);
  assert.equal(result.ok, true);
  assert.deepEqual(result.raw, []);
});

// --- Kernel integration ---------------------------------------------------------

test('Kernel appends the memory context block to the system prompt and enqueues a post-turn write', async () => {
  const cfg = defaultConfig();
  const writes: MemoryWriteJob[] = [];
  const memory = fakeMemory({
    async standingContext() {
      return [hit({ id: 's1', kind: 'standing_context', text: 'This workspace is a voice agent' })];
    },
    async enqueueWrite(j) {
      writes.push(j);
    },
  });
  const kernel = new Kernel(cfg, { providerId: 'fake', memory });
  let seenSystem = '';
  const fakeProvider: Provider = {
    id: 'fake',
    async listModels(): Promise<ModelInfo[]> {
      return [];
    },
    async validateKey(): Promise<boolean> {
      return true;
    },
    async *stream(req: ChatRequest): AsyncIterable<ProviderEvent> {
      seenSystem = req.system;
      yield { kind: 'text', text: 'ok' };
    },
  };
  kernel.providers.register(fakeProvider);
  await kernel.runTurn('what do you know about this workspace');
  assert.match(seenSystem, /voice agent/);
  // Post-turn enqueue is fire-and-forget; give the queue's drain a tick.
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].node.kind, 'trace');
});

test('Kernel textOnly turns skip memory context entirely', async () => {
  const cfg = defaultConfig();
  let calls = 0;
  const memory = fakeMemory({
    async standingContext() {
      calls++;
      return [];
    },
  });
  const kernel = new Kernel(cfg, { providerId: 'fake', memory });
  const fakeProvider: Provider = {
    id: 'fake',
    async listModels(): Promise<ModelInfo[]> {
      return [];
    },
    async validateKey(): Promise<boolean> {
      return true;
    },
    async *stream(): AsyncIterable<ProviderEvent> {
      yield { kind: 'text', text: 'ok' };
    },
  };
  kernel.providers.register(fakeProvider);
  await kernel.runTurn('practice question', { textOnly: true });
  assert.equal(calls, 0);
});
