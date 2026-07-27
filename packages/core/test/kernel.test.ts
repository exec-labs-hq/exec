import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { defaultConfig } from '../src/config.js';
import { Kernel } from '../src/kernel/Kernel.js';
import { ContextManager } from '../src/kernel/contextManager.js';
import { UndoStack } from '../src/core/undo.js';
import { makeUndoHook } from '../src/hooks/builtin/Undo.js';
import { makeControlTools } from '../src/tools/control.js';
import type { Message } from '../src/kernel/types.js';
import type { ToolSpec } from '../src/tools/Tool.js';
import type { ChatRequest, ModelInfo, Provider, ProviderEvent } from '../src/providers/Provider.js';

function ctxIn(dir: string): ContextManager {
  return new ContextManager(dir, defaultConfig(), 1000);
}

test('control tools mutate context and report usage', async () => {
  const ctx = ctxIn('.');
  const tools = makeControlTools(ctx, new UndoStack());
  const byName = (n: string) => tools.find((t) => t.name === n)!;

  await byName('set_model').handler({ model: 'claude-opus-4-8' }, ctx);
  assert.equal(ctx.model, 'claude-opus-4-8');

  await byName('set_approval_mode').handler({ mode: 'auto' }, ctx);
  assert.equal(ctx.approvalMode, 'auto');

  const bad = await byName('set_approval_mode').handler({ mode: 'nope' as any }, ctx);
  assert.equal(bad.ok, false);

  ctx.addUsage({ inputTokens: 100, outputTokens: 50 });
  const usage = await byName('get_usage').handler({}, ctx);
  assert.equal(usage.ok, true);
  assert.match(usage.summary, /100/);
});

test('undo hook + undo_last revert created and edited files', async () => {
  const dir = mkdtempSync(join(tmpdir(), "exec-undo-"));
  const ctx = ctxIn(dir);
  const stack = new UndoStack();
  const hook = makeUndoHook(stack);
  const undoLast = makeControlTools(ctx, stack).find((t) => t.name === 'undo_last')!;

  // created file → undo deletes it
  const created = join(dir, 'new.txt');
  await hook.run({ call: { id: '1', name: 'write_file', args: { path: 'new.txt' } } }, ctx);
  writeFileSync(created, 'hello');
  const r1 = await undoLast.handler({}, ctx);
  assert.equal(r1.ok, true);
  assert.equal(existsSync(created), false);

  // edited file → undo restores prior content
  const edited = join(dir, 'edit.txt');
  writeFileSync(edited, 'ORIGINAL');
  await hook.run({ call: { id: '2', name: 'edit_file', args: { path: 'edit.txt' } } }, ctx);
  writeFileSync(edited, 'CHANGED');
  const r2 = await undoLast.handler({}, ctx);
  assert.equal(r2.ok, true);
  assert.equal(readFileSync(edited, 'utf-8'), 'ORIGINAL');

  // empty stack
  const r3 = await undoLast.handler({}, ctx);
  assert.equal(r3.ok, false);
});

test('compaction folds older turns at a safe boundary', async () => {
  const ctx = ctxIn('.');
  const turn = (u: string): Message[] => [
    { role: 'user', content: u },
    { role: 'assistant', content: [{ type: 'tool_use', id: u, name: 'bash', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: u, content: 'ok' }] },
  ];
  for (let i = 0; i < 5; i++) for (const m of turn(`turn ${i}`)) ctx.push(m);
  const before = ctx.window().length;

  const folded = await ctx.compact();
  assert.ok(folded > 0);
  const win = ctx.window();
  assert.ok(win.length < before);
  // window must start with a user message (Anthropic requires it)
  assert.equal(win[0].role, 'user');
  // the new head carries the summary
  assert.match(String(win[0].content), /summarized/i);
});

test('kernel emits assistant text deltas before final text', async () => {
  const cfg = defaultConfig();
  const kernel = new Kernel(cfg, { providerId: 'fake' });
  const events: string[] = [];

  const fakeProvider: Provider = {
    id: 'fake',
    async listModels(): Promise<ModelInfo[]> {
      return [];
    },
    async validateKey(): Promise<boolean> {
      return true;
    },
    async *stream(_req: ChatRequest): AsyncIterable<ProviderEvent> {
      yield { kind: 'text', text: 'I checked the files. ' };
      yield { kind: 'text', text: 'The build is clean.' };
    },
  };

  kernel.providers.register(fakeProvider);
  kernel.bus.subscribe((ev) => {
    if (ev.type.startsWith('assistant_text')) {
      events.push(`${ev.type}:${String(ev.payload.text ?? '')}`);
    }
  });

  await kernel.runTurn('status');

  assert.deepEqual(events, [
    'assistant_text_delta:I checked the files. ',
    'assistant_text_delta:The build is clean.',
    'assistant_text_final:I checked the files. The build is clean.',
  ]);
});

test('kernel abort ends interrupted turn without emitting error', async () => {
  const cfg = defaultConfig();
  const kernel = new Kernel(cfg, { providerId: 'fake' });
  const controller = new AbortController();
  const events: string[] = [];

  const fakeProvider: Provider = {
    id: 'fake',
    async listModels(): Promise<ModelInfo[]> {
      return [];
    },
    async validateKey(): Promise<boolean> {
      return true;
    },
    async *stream(req: ChatRequest): AsyncIterable<ProviderEvent> {
      yield { kind: 'text', text: 'starting ' };
      if (req.signal?.aborted) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }
      await new Promise<void>((_resolve, reject) => {
        req.signal?.addEventListener(
          'abort',
          () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          },
          { once: true },
        );
      });
    },
  };

  kernel.providers.register(fakeProvider);
  kernel.bus.subscribe((ev) => {
    events.push(`${ev.type}:${JSON.stringify(ev.payload)}`);
    if (ev.type === 'assistant_text_delta') controller.abort();
  });

  await kernel.runTurn('status', { signal: controller.signal, epoch: 7 });

  assert.equal(
    events.some((event) => event.startsWith('error:')),
    false,
  );
  assert.ok(events.includes('turn_end:{"interrupted":true}'));
});

test('kernel abort during a pending confirmation unwinds the turn immediately', async () => {
  const cfg = defaultConfig();
  const controller = new AbortController();
  // A confirm seam that NEVER settles — the abort must not wait for it.
  let confirmRequested = false;
  const kernel = new Kernel(cfg, {
    providerId: 'fake',
    confirm: () =>
      new Promise<boolean>(() => {
        confirmRequested = true;
      }),
  });

  const fakeProvider: Provider = {
    id: 'fake',
    async listModels(): Promise<ModelInfo[]> {
      return [];
    },
    async validateKey(): Promise<boolean> {
      return true;
    },
    async *stream(_req: ChatRequest): AsyncIterable<ProviderEvent> {
      yield { kind: 'tool_call', id: 'tool-1', name: 'guarded_tool', args: {} };
    },
  };

  const guardedTool: ToolSpec = {
    name: 'guarded_tool',
    description: 'Tool gated behind confirmation.',
    risk: 'destructive',
    schema: { type: 'object', properties: {} },
    async handler(): Promise<{ ok: boolean; summary: string }> {
      throw new Error('tool must not execute: confirmation never approved');
    },
  };

  kernel.providers.register(fakeProvider);
  kernel.tools.register(guardedTool);
  kernel.hooks.register({
    event: 'PreToolUse',
    async run() {
      return { decision: 'ask' as const };
    },
  });

  const events: string[] = [];
  kernel.bus.subscribe((ev) => {
    events.push(`${ev.type}:${JSON.stringify(ev.payload)}`);
    // Barge-in arrives while the kernel is awaiting the confirm seam.
    if (ev.type === 'permission_request') setTimeout(() => controller.abort(), 5);
  });

  await kernel.runTurn('run the guarded tool', { signal: controller.signal, epoch: 3 });

  assert.equal(confirmRequested, true, 'the confirm seam was reached');
  assert.ok(events.includes('turn_end:{"interrupted":true}'));
  assert.equal(
    events.some((event) => event.startsWith('error:')),
    false,
  );
  // The dangling tool_use got a synthetic interrupted result (API contract).
  const messages = kernel.context.messages;
  const last = messages[messages.length - 1];
  assert.equal(last.role, 'user');
  assert.deepEqual(last.content, [
    {
      type: 'tool_result',
      tool_use_id: 'tool-1',
      content: 'interrupted by user',
      is_error: true,
    },
  ]);
});

test('kernel abort after tool_use adds interrupted tool_result blocks', async () => {
  const cfg = defaultConfig();
  const kernel = new Kernel(cfg, { providerId: 'fake' });
  const controller = new AbortController();

  const fakeProvider: Provider = {
    id: 'fake',
    async listModels(): Promise<ModelInfo[]> {
      return [];
    },
    async validateKey(): Promise<boolean> {
      return true;
    },
    async *stream(_req: ChatRequest): AsyncIterable<ProviderEvent> {
      yield { kind: 'tool_call', id: 'tool-1', name: 'slow_tool', args: {} };
    },
  };

  const slowTool: ToolSpec = {
    name: 'slow_tool',
    description: 'Slow test tool.',
    risk: 'safe',
    schema: { type: 'object', properties: {} },
    async handler(): Promise<{ ok: boolean; summary: string }> {
      throw new Error('tool should not execute after abort');
    },
  };

  kernel.providers.register(fakeProvider);
  kernel.tools.register(slowTool);
  kernel.bus.subscribe((ev) => {
    if (ev.type === 'tool_call') controller.abort();
  });

  await kernel.runTurn('use tool', { signal: controller.signal, epoch: 11 });

  const messages = kernel.context.messages;
  const last = messages[messages.length - 1];
  assert.equal(last.role, 'user');
  assert.deepEqual(last.content, [
    {
      type: 'tool_result',
      tool_use_id: 'tool-1',
      content: 'interrupted by user',
      is_error: true,
    },
  ]);
});
