/**
 * Deep end-to-end integration test spawning a REAL Node child-process ACP server
 * over stdio pipes through `HarnessHost` + `AntigravityCliAdapter` (`AcpPackAdapter`).
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { HarnessHost } from '../../src/harness-host/host.js';
import { AntigravityCliAdapter } from '../../src/harness-host/packs/antigravity_cli/index.js';
import type {
  HarnessEventEnvelope,
  HarnessHostToHost,
  HarnessResponse,
} from '../../src/harness-host/protocol.js';

const REAL_ACP_CHILD_SERVER_MJS = `
import readline from 'node:readline';

let nextReqId = 100;
const pending = new Map();
let slowPromptId = null;

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\\n');
}

function requestClient(method, params) {
  const id = nextReqId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    send({ jsonrpc: '2.0', id, method, params });
  });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) {
    const res = pending.get(msg.id);
    if (res) { pending.delete(msg.id); res(msg.result); }
    return;
  }
  if (msg.method === 'session/cancel') {
    if (slowPromptId !== null) {
      const id = slowPromptId;
      slowPromptId = null;
      send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } });
    }
    return;
  }
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
        agentInfo: { name: 'real-stdio-acp-stub', version: '1.0.0' },
      },
    });
    return;
  }
  if (msg.method === 'session/new') {
    const serverNames = (msg.params?.mcpServers ?? []).map((s) => s.name).sort();
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'stdio-session-' + serverNames.join('+'),
        configOptions: [
          {
            id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'agy-default',
            options: [{ value: 'agy-default', name: 'Default' }, { value: 'agy-pro', name: 'Pro' }],
          },
          {
            id: 'thought_level', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: 'low',
            options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
          },
          {
            id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'agent',
            options: [{ value: 'agent', name: 'Agent' }, { value: 'plan', name: 'Plan' }],
          },
        ],
      },
    });
    return;
  }
  if (msg.method === 'session/resume' || msg.method === 'session/set_config_option') {
    send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: [], modes: { currentModeId: 'plan', availableModes: [{ id: 'plan', name: 'Plan' }] } } });
    return;
  }
  if (msg.method === 'session/prompt') {
    const sessionId = msg.params.sessionId;
    const text = msg.params.prompt?.[0]?.text ?? '';
    if (text.includes('EXIT_EARLY')) { process.exit(12); return; }
    if (text.includes('SLOW_TURN')) {
      slowPromptId = msg.id;
      return;
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', messageId: 'm1', content: { type: 'text', text: 'Planning...' } } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'Inspect repo', status: 'in_progress' } } });
    const approval = await requestClient('session/request_permission', {
      sessionId,
      toolCall: { toolCallId: 'perm-1', title: 'Apply schema migration' },
      options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }],
    });
    const question = await requestClient('session/request_permission', {
      sessionId,
      toolCall: { toolCallId: 'interaction_q1', title: 'Target engine?' },
      options: [{ optionId: 'pg', name: 'PostgreSQL', kind: 'allow_once' }, { optionId: 'sqlite', name: 'SQLite', kind: 'allow_once' }],
    });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed' } } });
    const summary = 'Approved=' + approval?.outcome?.optionId + ';DB=' + question?.outcome?.optionId;
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: summary } } } });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`;

test('HarnessHost drives a real child-process ACP server through create, MCP, models cache, approvals, questions, resume, and interrupt', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'exec-universal-acp-'));
  const serverScript = join(tempDir, 'acp-server.mjs');
  const launcherScript = join(tempDir, 'fake-agy');
  writeFileSync(serverScript, REAL_ACP_CHILD_SERVER_MJS, 'utf8');
  writeFileSync(
    launcherScript,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "1.5.6"; exit 0; fi\nexec "${process.execPath}" "${serverScript}" "$@"\n`,
    { mode: 0o755 },
  );

  const prevCmd = process.env.EXEC_MCP_COMMAND;
  const prevSock = process.env.EXEC_MCP_SOCKET;
  process.env.EXEC_MCP_COMMAND = '/tmp/exec-mcp-stub';
  process.env.EXEC_MCP_SOCKET = '/tmp/exec-mcp.sock';

  const frames: HarnessHostToHost[] = [];
  const events: HarnessEventEnvelope[] = [];
  const waiters: Array<{
    readonly predicate: (ev: HarnessEventEnvelope) => boolean;
    readonly resolve: (ev: HarnessEventEnvelope) => void;
    readonly reject: (error: Error) => void;
  }> = [];

  const hostRef: { current?: HarnessHost } = {};
  const adapter = new AntigravityCliAdapter({
    executablePath: launcherScript,
    emit: (sessionId, event) => hostRef.current!.eventSink()(sessionId, event),
  });
  const host = new HarnessHost({
    hostVersion: '1.0.0-test',
    adapters: [adapter],
    transport: {
      send: (frame) => {
        frames.push(frame);
        if (frame.t === 'fatal') {
          for (const waiter of [...waiters]) waiter.reject(new Error('Harness host stopped unexpectedly.'));
        }
        if (frame.t === 'event') {
          events.push(frame.envelope);
          for (let i = waiters.length - 1; i >= 0; i -= 1) {
            const waiter = waiters[i]!;
            if (waiter.predicate(frame.envelope)) {
              waiters.splice(i, 1);
              waiter.resolve(frame.envelope);
            }
          }
          if (frame.envelope.event.kind === 'error') {
            for (const waiter of [...waiters]) waiter.reject(new Error(frame.envelope.event.failure.message));
          }
        }
      },
      log: () => undefined,
    },
  });
  hostRef.current = host;

  const rpc = async (id: string, payload: Record<string, unknown>): Promise<HarnessResponse> => {
    await host.handleLine(JSON.stringify({ t: 'request', id, payload }));
    const frame = frames.find((f) => f.t === 'response' && f.id === id);
    assert.ok(frame && frame.t === 'response', `missing response for ${id}`);
    if (!frame.ok) throw new Error(`${frame.error?.code ?? 'err'}: ${frame.error?.message ?? 'failed'}`);
    assert.ok(frame.payload, `missing payload for ${id}`);
    return frame.payload;
  };

  const waitForEvent = (predicate: (ev: HarnessEventEnvelope) => boolean, deadlineMs = 5_000): Promise<HarnessEventEnvelope> => {
    const existing = events.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const dispose = () => {
        clearTimeout(timer);
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
      };
      const waiter = { predicate,
        resolve: (event: HarnessEventEnvelope) => { dispose(); resolve(event); },
        reject: (error: Error) => { dispose(); reject(error); },
      };
      const timer = setTimeout(() => waiter.reject(new Error('Timed out waiting for a harness event.')), deadlineMs);
      waiters.push(waiter);
    });
  };

  try {
    const customMcp = JSON.stringify([
      { name: 'docs_mcp', type: 'stdio', command: '/usr/bin/true', args: [], env: {} },
    ]);
    const created = await rpc('req-create', {
      op: 'session.create', sessionId: 'sess-real-1', threadId: 'thread-real-1',
      harnessId: 'antigravity_cli', worktreePath: tempDir, modelId: 'agy-pro',
      filePolicy: 'mutating', mcpToken: 'ValidCapabilityToken_123', customMcpConfig: customMcp,
    });
    assert.equal(created.op, 'session.ready');
    const nativeSessionId = created.binding.nativeSessionId;
    assert.equal(nativeSessionId, 'stdio-session-docs_mcp+exec_349bb229a4642a308e8add94');
    assert.equal(created.models.length, 2);

    const listed = await rpc('req-models', {
      op: 'models.list', harnessId: 'antigravity_cli', threadId: 'thread-real-1', worktreePath: tempDir,
    });
    assert.equal(listed.op, 'models.list');
    assert.deepEqual(listed.models.map((m) => m.id), ['agy-default', 'agy-pro']);

    await rpc('req-send', {
      op: 'session.send', sessionId: 'sess-real-1', execTurnId: 'turn-real-1', text: 'Run full workflow', effort: 'high',
    });
    await waitForEvent((e) => e.event.kind === 'approval_request');
    await rpc('req-approve', {
      op: 'session.respond', sessionId: 'sess-real-1', nativeRequestId: 'perm-1',
      response: { decision: 'allow_once', allow: true },
    });

    const qEvent = await waitForEvent((e) => e.event.kind === 'question');
    assert.equal(qEvent.event.kind, 'question');
    assert.deepEqual(qEvent.event.choices, ['PostgreSQL', 'SQLite']);
    await rpc('req-answer', {
      op: 'session.respond', sessionId: 'sess-real-1', nativeRequestId: 'interaction_q1',
      response: { answer: 'PostgreSQL' },
    });

    const completedMsg = await waitForEvent((e) => e.event.kind === 'message_completed');
    assert.equal(completedMsg.event.kind, 'message_completed');
    assert.equal(completedMsg.event.text, 'Approved=allow_once;DB=pg');
    await waitForEvent((e) => e.event.kind === 'turn' && e.event.status === 'completed');
    assert.ok(events.some((e) => e.event.kind === 'reasoning_delta' && e.event.text === 'Planning...'));
    assert.ok(events.some((e) => e.event.kind === 'activity' && e.event.status === 'succeeded'));
    await rpc('req-close-1', { op: 'session.close', sessionId: 'sess-real-1' });

    const resumed = await rpc('req-resume', {
      op: 'session.resume', sessionId: 'sess-real-2', threadId: 'thread-real-1',
      harnessId: 'antigravity_cli', worktreePath: tempDir, nativeSessionId,
      filePolicy: 'read_only',
    });
    assert.equal(resumed.op, 'session.ready');

    await rpc('req-slow', {
      op: 'session.send', sessionId: 'sess-real-2', execTurnId: 'turn-real-slow', text: 'SLOW_TURN',
    });
    await rpc('req-interrupt', { op: 'session.interrupt', sessionId: 'sess-real-2' });
    await waitForEvent(
      (e) => e.sessionId === 'sess-real-2' && e.event.kind === 'turn' && e.event.status === 'interrupted',
    );
    await rpc('req-close-2', { op: 'session.close', sessionId: 'sess-real-2' });
    assert.equal(await Promise.race([
      waitForEvent(() => false, 15).then(() => 'resolved', () => 'bounded'),
      new Promise((resolve) => setTimeout(() => resolve('unbounded'), 80)),
    ]), 'bounded', 'REV-020 missing events must have an explicit deadline');
    await rpc('req-create-exit', {
      op: 'session.create', sessionId: 'sess-exit', threadId: 'thread-exit',
      harnessId: 'antigravity_cli', worktreePath: tempDir,
    });
    const waiting = waitForEvent((event) => event.sessionId === 'sess-exit' && event.event.kind === 'question').then(() => 'resolved', () => 'closed');
    await rpc('req-send-exit', { op: 'session.send', sessionId: 'sess-exit', execTurnId: 'turn-exit', text: 'EXIT_EARLY' });
    assert.equal(await Promise.race([
      waiting,
      new Promise((resolve) => setTimeout(() => resolve('unbounded'), 150)),
    ]), 'closed', 'REV-020 child exit must reject waiters before the deadline');
  } finally {
    await host.shutdown();
    if (prevCmd !== undefined) process.env.EXEC_MCP_COMMAND = prevCmd;
    else delete process.env.EXEC_MCP_COMMAND;
    if (prevSock !== undefined) process.env.EXEC_MCP_SOCKET = prevSock;
    else delete process.env.EXEC_MCP_SOCKET;
    rmSync(tempDir, { recursive: true, force: true });
  }
});
