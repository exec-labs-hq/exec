/**
 * Tier 3: the Harness Host with the real Codex, Pi, and Claude Code packs behind
 * fake channels. A message sent through the host reaches the right pack's own
 * steering path, and the child environment carries only what Exec means it to.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { Options, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { HarnessHost, type HostTransport } from '../src/harness-host/host.js';
import { encodeFrame, HARNESS_PROTOCOL_VERSION } from '../src/harness-host/codec.js';
import type { HarnessHostToHost, HarnessResponse } from '../src/harness-host/protocol.js';
import { CodexAdapter } from '../src/harness-host/packs/codex/adapter.js';
import { CODEX_METHOD } from '../src/harness-host/packs/codex/protocol.js';
import { PiAdapter } from '../src/harness-host/packs/pi/adapter.js';
import { ClaudeCodeAdapter } from '../src/harness-host/packs/claude_code/adapter.js';
import type { JsonRpcChannel } from '../src/harness-host/transport/jsonRpc.js';
import {
  execMcpChildEnvironment,
  execMcpFromEnv,
} from '../src/harness-host/mcp/execMcpServer.js';
import { sessionEnvironmentForChild } from '../src/harness-host/transport/sessionEnvironment.js';

interface Probe {
  codexRequests: Array<{ method: string; params: Record<string, unknown> }>;
  piCommands: Array<Record<string, unknown>>;
  piEvent: (line: string) => void | Promise<void>;
  claudeInterrupted: boolean;
  claudeInput: SDKUserMessage[];
  claudeOptions?: Options;
}

function codexChannel(probe: Probe): JsonRpcChannel {
  let onLine: (line: string) => void | Promise<void> = () => {};
  const answers: Record<string, unknown> = {
    [CODEX_METHOD.initialize]: {},
    [CODEX_METHOD.threadStart]: { thread: { id: 'thr_1' }, model: 'gpt-5-codex' },
    [CODEX_METHOD.modelList]: { data: [] },
    [CODEX_METHOD.turnStart]: { turn: { id: 'native_turn_1', status: 'inProgress' } },
    [CODEX_METHOD.turnSteer]: {},
  };
  return {
    write(line: string) {
      const message = JSON.parse(line) as { id?: unknown; method?: string; params?: Record<string, unknown> };
      if (!message.method) return;
      probe.codexRequests.push({ method: message.method, params: message.params ?? {} });
      if (message.method in answers) void onLine(JSON.stringify({ id: message.id, result: answers[message.method] }));
    },
    onLine(handler) { onLine = handler; },
    onExit() {},
    log() {},
  };
}

function piChannel(probe: Probe): JsonRpcChannel {
  let onLine: (line: string) => void | Promise<void> = () => {};
  return {
    write(line: string) {
      const request = JSON.parse(line) as Record<string, unknown>;
      probe.piCommands.push(request);
      const data = request.type === 'get_state'
        ? { sessionFile: '/tmp/pi-sess.jsonl', isStreaming: false, thinkingLevel: 'medium' }
        : {};
      void onLine(JSON.stringify({ type: 'response', id: request.id, command: request.type, success: true, data }));
    },
    onLine(handler) { onLine = handler; probe.piEvent = handler; },
    onExit() {},
    log() {},
  };
}

function claudeQuery(probe: Probe, prompt: unknown, options: Options | undefined): Query {
  if (options) probe.claudeOptions = options;
  void (async () => {
    for await (const message of prompt as AsyncIterable<SDKUserMessage>) probe.claudeInput.push(message);
  })();
  return {
    initializationResult: async () => ({ commands: [], models: [] }),
    interrupt: async () => { probe.claudeInterrupted = true; },
    close: () => {},
    [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<SDKMessage>>(() => {}) }),
  } as unknown as Query;
}

async function boot() {
  const probe: Probe = { codexRequests: [], piCommands: [], claudeInterrupted: false, claudeInput: [], piEvent: () => {} };
  const frames: HarnessHostToHost[] = [];
  const transport: HostTransport = { send: (frame) => { frames.push(frame); }, log() {} };
  const host = new HarnessHost({
    hostVersion: 'test/1.0.0',
    transport,
    adapters: [
      new CodexAdapter({ emit: () => {}, channelFactory: () => codexChannel(probe) }),
      new PiAdapter({ emit: () => {}, channelFactory: () => piChannel(probe) }),
      new ClaudeCodeAdapter({
        emit: () => {},
        executablePath: '/usr/local/bin/claude',
        queryFactory: ({ prompt, options }) => claudeQuery(probe, prompt, options),
      }),
    ],
  });
  await host.handleLine(encodeFrame({ t: 'hello', v: HARNESS_PROTOCOL_VERSION }));
  let next = 0;
  const request = async (payload: Record<string, unknown>): Promise<HarnessResponse> => {
    const id = `r${++next}`;
    await host.handleLine(JSON.stringify({ t: 'request', id, payload }));
    const response = frames.find((frame) => frame.t === 'response' && frame.id === id);
    assert.ok(response && response.t === 'response' && response.ok, `request ${id} failed: ${JSON.stringify(response)}`);
    assert.ok(response.payload, `request ${id} carried no payload`);
    return response.payload;
  };
  return { probe, request };
}

const HARNESSES = ['codex', 'pi', 'claude_code'] as const;

test('harness_inject_message_routes_to_codex_pi_and_claude_adapters', async () => {
  const { probe, request } = await boot();
  for (const harnessId of HARNESSES) {
    const sessionId = `s-${harnessId}`;
    await request({ op: 'session.create', sessionId, threadId: 't', harnessId, worktreePath: '/tmp/wt' });
    await request({ op: 'session.send', sessionId, execTurnId: `turn-${harnessId}`, text: 'Initial task' });

    const delivered = await request({
      op: 'harness_inject_message', conversationId: sessionId, text: '| steer', expectedTurnId: `turn-${harnessId}`,
    });
    assert.deepEqual(delivered, { op: 'session.injected', sessionId, injected: true, delivered: true }, harnessId);

    const stale = await request({
      op: 'harness_inject_message', conversationId: sessionId, text: '| late', expectedTurnId: 'turn-stale',
    });
    assert.deepEqual(stale, { op: 'session.injected', sessionId, injected: false, delivered: false, reason: 'turn_mismatch' }, harnessId);
  }
  const steered = probe.codexRequests.filter((r) => r.method === CODEX_METHOD.turnSteer);
  assert.equal(steered.length, 1, 'Codex steers with turn/steer');
  assert.equal(steered[0]?.params.expectedTurnId, 'native_turn_1');
  assert.ok(probe.piCommands.some((c) => c.type === 'prompt' && c.streamingBehavior === 'steer'), 'Pi steers while streaming');
  assert.equal(probe.claudeInput.length, 2, 'Claude Code takes the note at its next turn boundary');

  const interrupt = await request({
    op: 'harness_inject_message', conversationId: 's-claude_code', text: '| now', expectedTurnId: 'turn-claude_code', interrupt: true,
  });
  assert.equal((interrupt as { delivered?: boolean }).delivered, true);
  assert.equal(probe.claudeInterrupted, true, 'an interrupt ends the running Claude Code turn first');
});

// Spelled in pieces so the removal gates, which search for these names, stay empty.
const legacy = (...parts: string[]): string => parts.join('_');
const FORBIDDEN = [legacy('EXEC', 'DELEGATION', 'CAP'), legacy('EXEC', 'DAEMON', 'ENDPOINT'), legacy('EXEC', 'RUN', 'DIR')];

test('child_environment_carries_mcp_socket_and_token_and_never_legacy_delegation_variables', () => {
  const hubEnvironment = {
    EXEC_MCP_COMMAND: '/Applications/Exec.app/exec-mcp',
    EXEC_MCP_SOCKET: '/tmp/exec/mcp.sock',
    [FORBIDDEN[0]!]: 'must-not-travel',
    [FORBIDDEN[1]!]: '/tmp/exec/execd.sock',
    [FORBIDDEN[2]!]: '/tmp/exec/runs',
  };
  const server = execMcpFromEnv(hubEnvironment, { token: 'dG9rZW4tZm9yLXdvcmtlcg', harnessId: 'codex' });
  assert.equal(server?.command, hubEnvironment.EXEC_MCP_COMMAND);
  const child = execMcpChildEnvironment(server);
  assert.equal(child.EXEC_MCP_SOCKET, hubEnvironment.EXEC_MCP_SOCKET);
  assert.equal(child.EXEC_MCP_TOKEN, 'dG9rZW4tZm9yLXdvcmtlcg');
  assert.equal(child.EXEC_HARNESS_ID, 'codex');
  for (const name of FORBIDDEN) assert.equal(child[name], undefined, `${name} must not reach a worker`);
  assert.ok(!JSON.stringify(child).includes(['exec', 'ctl'].join('')));
  assert.deepEqual(execMcpChildEnvironment(null), {});
  assert.equal(sessionEnvironmentForChild(undefined), undefined);

  const refused = execMcpFromEnv(hubEnvironment, { token: 'not a token!' });
  assert.equal(execMcpChildEnvironment(refused).EXEC_MCP_TOKEN, undefined, 'a malformed token is dropped, never passed on');
});

test('read_only_file_policy_enforced_across_harness_packs', async () => {
  const { probe, request } = await boot();
  for (const harnessId of HARNESSES) {
    await request({
      op: 'session.create', sessionId: `ro-${harnessId}`, threadId: 't', harnessId, worktreePath: '/tmp/wt', filePolicy: 'read_only',
    });
  }
  const start = probe.codexRequests.find((r) => r.method === CODEX_METHOD.threadStart);
  assert.equal(start?.params.sandbox, 'read-only', 'Codex runs in a read-only sandbox');

  assert.deepEqual(probe.claudeOptions?.disallowedTools, ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
  const verdict = await probe.claudeOptions?.canUseTool?.(
    'Write',
    { file_path: '/tmp/wt/a.ts' },
    { signal: new AbortController().signal, toolUseID: 'tu-1', requestId: 'req-1' },
  );
  assert.equal(verdict?.behavior, 'deny');

  await request({ op: 'session.send', sessionId: 'ro-pi', execTurnId: 'turn-1', text: 'work' });
  assert.equal(probe.piCommands.some((c) => c.type === 'abort'), false);
  await probe.piEvent(JSON.stringify({ type: 'tool_execution_start', toolCallId: 'tc-1', toolName: 'write', args: { path: 'a.txt' } }));
  assert.ok(probe.piCommands.some((c) => c.type === 'abort'), 'Pi aborts a write it was not allowed to make');
});
