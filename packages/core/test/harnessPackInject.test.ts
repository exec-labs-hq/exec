/**
 * Per-pack mid-turn steering (`inject`) and `filePolicy: 'read_only'`
 * enforcement tests for Codex, Pi, and Claude Code (`O4.2`-`O4.4`, `OR.6`).
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { Options, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { CodexAdapter } from '../src/harness-host/packs/codex/adapter.js';
import { CODEX_APPROVAL, CODEX_DECISION, CODEX_METHOD } from '../src/harness-host/packs/codex/protocol.js';
import { PiAdapter } from '../src/harness-host/packs/pi/adapter.js';
import { ClaudeCodeAdapter } from '../src/harness-host/packs/claude_code/adapter.js';
import type { JsonRpcChannel } from '../src/harness-host/transport/jsonRpc.js';

test('CodexAdapter.inject sends turn/steer with expectedTurnId and enforces read_only filePolicy', async () => {
  const sentRequests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const serverResponses: Array<{ id: unknown; result: unknown }> = [];
  let onLineHandler: (line: string) => void | Promise<void> = () => {};

  const channel: JsonRpcChannel = {
    write(line: string) {
      const msg = JSON.parse(line) as { id?: unknown; method?: string; params?: Record<string, unknown>; result?: unknown };
      if (msg.method) {
        sentRequests.push({ method: msg.method, params: msg.params ?? {} });
        if (msg.method === CODEX_METHOD.initialize) {
          void onLineHandler(JSON.stringify({ id: msg.id, result: {} }));
        } else if (msg.method === CODEX_METHOD.threadStart) {
          void onLineHandler(JSON.stringify({ id: msg.id, result: { thread: { id: 'thr_1' }, model: 'gpt-5-codex' } }));
        } else if (msg.method === CODEX_METHOD.modelList) {
          void onLineHandler(JSON.stringify({ id: msg.id, result: { data: [] } }));
        } else if (msg.method === CODEX_METHOD.turnStart) {
          void onLineHandler(JSON.stringify({ id: msg.id, result: { turn: { id: 'native_turn_1', status: 'inProgress' } } }));
        } else if (msg.method === CODEX_METHOD.turnSteer) {
          void onLineHandler(JSON.stringify({ id: msg.id, result: {} }));
        }
      } else if (msg.result !== undefined) {
        serverResponses.push({ id: msg.id, result: msg.result });
      }
    },
    onLine(handler) { onLineHandler = handler; },
    onExit() {},
    log() {},
  };

  const adapter = new CodexAdapter({ emit: () => {}, channelFactory: () => channel });
  const ready = await adapter.create({
    sessionId: 'c1',
    bindingGeneration: 1,
    threadId: 't1',
    worktreePath: '/tmp/wt',
    filePolicy: 'read_only',
  });
  const startCall = sentRequests.find((r) => r.method === CODEX_METHOD.threadStart);
  assert.equal(startCall?.params.sandbox, 'read-only');

  await onLineHandler(JSON.stringify({ id: 'srv-1', method: CODEX_APPROVAL.fileChange, params: {} }));
  assert.deepEqual(serverResponses[0], { id: 'srv-1', result: { decision: CODEX_DECISION.decline } });

  assert.deepEqual(await adapter.inject(ready.session, 'early'), { injected: false, reason: 'no_active_turn' });
  await adapter.send(ready.session, 'do work', { execTurnId: 'exec-1' });
  assert.deepEqual(await adapter.inject(ready.session, 'steered note'), { injected: true });
  const steerCall = sentRequests.find((r) => r.method === CODEX_METHOD.turnSteer);
  assert.deepEqual(steerCall?.params, {
    threadId: 'thr_1',
    input: [{ type: 'text', text: 'steered note' }],
    expectedTurnId: 'native_turn_1',
  });
});

test('PiAdapter.inject sends prompt with streamingBehavior: steer and aborts mutating tools when read_only', async () => {
  const sentCommands: Array<Record<string, unknown>> = [];
  let onLineHandler: (line: string) => void | Promise<void> = () => {};

  const channel: JsonRpcChannel = {
    write(line: string) {
      const req = JSON.parse(line) as Record<string, unknown>;
      sentCommands.push(req);
      const type = String(req.type ?? '');
      if (type === 'get_state') {
        void onLineHandler(JSON.stringify({
          type: 'response', id: req.id, command: type, success: true,
          data: { sessionFile: '/tmp/pi-sess.jsonl', isStreaming: false, thinkingLevel: 'medium' },
        }));
      } else if (type === 'get_available_models' || type === 'get_commands') {
        void onLineHandler(JSON.stringify({
          type: 'response', id: req.id, command: type, success: true, data: {},
        }));
      } else {
        void onLineHandler(JSON.stringify({
          type: 'response', id: req.id, command: type, success: true, data: {},
        }));
      }
    },
    onLine(handler) { onLineHandler = handler; },
    onExit() {},
    log() {},
  };

  const adapter = new PiAdapter({ emit: () => {}, channelFactory: () => channel });
  const ready = await adapter.create({
    sessionId: 'pi-1',
    bindingGeneration: 1,
    threadId: 't-pi',
    worktreePath: '/tmp/wt',
    filePolicy: 'read_only',
  });

  assert.deepEqual(await adapter.inject(ready.session, 'idle'), { injected: false, reason: 'no_active_turn' });
  await adapter.send(ready.session, 'initial prompt', { execTurnId: 'turn-1' });
  assert.deepEqual(await adapter.inject(ready.session, 'steered prompt'), { injected: true });

  const steerCmd = sentCommands.find((c) => c.type === 'prompt' && c.streamingBehavior === 'steer');
  assert.ok(steerCmd);
  assert.equal(steerCmd.message, 'steered prompt');

  // Mutating tool execution triggers abort when filePolicy is read_only
  await onLineHandler(JSON.stringify({
    type: 'tool_execution_start',
    toolCallId: 'tc-1',
    toolName: 'write',
    args: { path: 'a.txt' },
  }));
  assert.ok(sentCommands.some((c) => c.type === 'abort'));
});

test('ClaudeCodeAdapter.inject queues boundary input, interrupts on interrupt: true, and enforces read_only filePolicy', async () => {
  const seenInput: SDKUserMessage[] = [];
  let interrupted = false;
  let capturedOptions: Options | undefined;

  const adapter = new ClaudeCodeAdapter({
    emit: () => {},
    executablePath: '/usr/local/bin/claude',
    queryFactory: ({ prompt, options }) => {
      capturedOptions = options;
      const iter = prompt as AsyncIterable<SDKUserMessage>;
      void (async () => {
        for await (const msg of iter) {
          seenInput.push(msg);
        }
      })();
      return {
        initializationResult: async () => ({ commands: [], models: [] }),
        interrupt: async () => { interrupted = true; },
        close: () => {},
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise<IteratorResult<SDKMessage>>(() => {}),
        }),
      } as unknown as Query;
    },
  });

  const ready = await adapter.create({
    sessionId: 'cc-1',
    bindingGeneration: 1,
    threadId: 't-cc',
    worktreePath: '/tmp/wt',
    filePolicy: 'read_only',
  });

  assert.deepEqual(capturedOptions?.disallowedTools, ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
  const canUseWrite = await capturedOptions?.canUseTool?.(
    'Write',
    { file_path: '/tmp/wt/foo.ts' },
    { signal: new AbortController().signal, toolUseID: 'tu-1', requestId: 'req-1' },
  );
  assert.equal(canUseWrite?.behavior, 'deny');

  assert.deepEqual(await adapter.inject(ready.session, 'idle'), { injected: false, reason: 'no_active_turn' });
  await adapter.send(ready.session, 'first task', { execTurnId: 'turn-cc-1' });
  assert.deepEqual(await adapter.inject(ready.session, 'boundary note', { interrupt: true }), { injected: true });
  assert.equal(interrupted, true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(seenInput.length, 2);
});

test('PiAdapter.inject keeps activeExecTurnId alive across sub-turns until agentSettled', async () => {
  const emitted: Array<{ eventId: string; kind: string; execTurnId?: string }> = [];
  let onLineHandler: (line: string) => void | Promise<void> = () => {};
  const channel: JsonRpcChannel = {
    write(line: string) {
      const req = JSON.parse(line) as Record<string, unknown>;
      const type = String(req.type ?? '');
      const data = type === 'get_state'
        ? { sessionFile: '/tmp/pi-sess.jsonl', isStreaming: false, thinkingLevel: 'medium' }
        : {};
      void onLineHandler(JSON.stringify({ type: 'response', id: req.id, command: type, success: true, data }));
    },
    onLine(handler) { onLineHandler = handler; },
    onExit() {},
    log() {},
  };
  const adapter = new PiAdapter({
    emit: (_sid, ev) => { emitted.push({ eventId: ev.eventId, kind: ev.event.kind, execTurnId: ev.execTurnId }); },
    channelFactory: () => channel,
  });
  const ready = await adapter.create({ sessionId: 'pi-steer', bindingGeneration: 1, threadId: 't-pi', worktreePath: '/tmp/wt' });
  await adapter.send(ready.session, 'step one', { execTurnId: 'turn-pi-1' });
  await onLineHandler(JSON.stringify({ type: 'agent_start' }));
  assert.deepEqual(await adapter.inject(ready.session, 'also check login', { interrupt: false }), { injected: true });
  await onLineHandler(JSON.stringify({ type: 'turn_end' }));
  await onLineHandler(JSON.stringify({
    type: 'message_end',
    message: { role: 'assistant', id: 'm-steered', content: [{ type: 'text', text: 'Checked login too.' }] },
  }));
  await onLineHandler(JSON.stringify({ type: 'agent_end' }));
  await onLineHandler(JSON.stringify({ type: 'agent_settled' }));

  const turnCompleted = emitted.filter((e) => e.kind === 'turn' && e.eventId.endsWith(':completed'));
  assert.equal(turnCompleted.length, 1);
  assert.equal(turnCompleted[0]?.execTurnId, 'turn-pi-1');
  const messageEvents = emitted.filter((e) => e.kind === 'message_completed');
  assert.equal(messageEvents.length, 1);
});
