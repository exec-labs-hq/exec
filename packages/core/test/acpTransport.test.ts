import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import * as acp from '@agentclientprotocol/sdk';

import { AcpChildProcess, AcpClient } from '../src/harness-host/transport/acp.js';

function streamPair(): readonly [acp.Stream, acp.Stream] {
  const clientToAgent = new TransformStream<acp.AnyMessage, acp.AnyMessage>();
  const agentToClient = new TransformStream<acp.AnyMessage, acp.AnyMessage>();
  return [
    { writable: clientToAgent.writable, readable: agentToClient.readable },
    { writable: agentToClient.writable, readable: clientToAgent.readable },
  ];
}

test('ACP transport negotiates, preserves task text, and handles native callbacks', async () => {
  const [clientStream, agentStream] = streamPair();
  const updates: acp.SessionNotification[] = [];
  let exactPrompt = '';
  let cancelledSession = '';

  const agent = acp
    .agent({ name: 'fixture agent' })
    .onRequest(acp.methods.agent.initialize, ({ params }) => ({
      protocolVersion: params.protocolVersion,
      agentCapabilities: { loadSession: true },
    }))
    .onRequest(acp.methods.agent.session.new, () => ({ sessionId: 'native-session-1' }))
    .onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => {
      exactPrompt = params.prompt[0]?.type === 'text' ? params.prompt[0].text : '';
      await client.notify(acp.methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'message-1',
          content: { type: 'text', text: 'Done' },
        },
      });
      const permission = await client.request(acp.methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { toolCallId: 'tool-1', title: 'Edit package.json' },
        options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }],
      });
      assert.deepEqual(permission, { outcome: { outcome: 'selected', optionId: 'allow' } });
      return { stopReason: 'end_turn' };
    })
    .onNotification(acp.methods.agent.session.cancel, ({ params }) => {
      cancelledSession = params.sessionId;
    });
  agent.connect(agentStream);

  const client = await AcpClient.connect({
    stream: clientStream,
    onSessionUpdate: (update) => { updates.push(update); },
    onPermissionRequest: async () => ({
      outcome: { outcome: 'selected', optionId: 'allow' },
    }),
  });
  const session = await client.newSession({ cwd: '/tmp/exec-worktree', mcpServers: [] });
  const exact = '  Preserve this task exactly. 😀  ';
  const completed = await client.prompt({
    sessionId: session.sessionId,
    prompt: [{ type: 'text', text: exact }],
  });
  await client.cancel(session.sessionId);

  assert.equal(exactPrompt, exact);
  assert.equal(completed.stopReason, 'end_turn');
  assert.equal(updates[0]?.update.sessionUpdate, 'agent_message_chunk');
  assert.equal(cancelledSession, 'native-session-1');
  client.close();
});

test('ACP prompt stays alive while the agent continues publishing session updates', async () => {
  const [clientStream, agentStream] = streamPair();
  const agent = acp
    .agent({ name: 'slow fixture agent' })
    .onRequest(acp.methods.agent.initialize, ({ params }) => ({
      protocolVersion: params.protocolVersion,
      agentCapabilities: {},
    }))
    .onRequest(acp.methods.agent.session.new, () => ({ sessionId: 'native-session-1' }))
    .onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => {
      // Keep enough scheduler headroom for a loaded CI runner. Without the
      // renewal this still exceeds the deadline; with it, the turn completes.
      await new Promise((resolve) => setTimeout(resolve, 150));
      await client.notify(acp.methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'message-1',
          content: { type: 'text', text: 'Still working' },
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      return { stopReason: 'end_turn' };
    });
  agent.connect(agentStream);

  const client = await AcpClient.connect({
    stream: clientStream,
    onSessionUpdate: () => {},
    onPermissionRequest: async () => ({ outcome: { outcome: 'cancelled' } }),
    requestTimeoutMs: 250,
  });
  const session = await client.newSession({ cwd: '/tmp/exec-worktree', mcpServers: [] });
  const result = await client.prompt({
    sessionId: session.sessionId,
    prompt: [{ type: 'text', text: 'Keep working.' }],
  });

  assert.equal(result.stopReason, 'end_turn');
  client.close();
});

test('ACP prompt stays alive while a native permission decision is pending', async () => {
  const [clientStream, agentStream] = streamPair();
  const agent = acp
    .agent({ name: 'permission fixture agent' })
    .onRequest(acp.methods.agent.initialize, ({ params }) => ({
      protocolVersion: params.protocolVersion,
      agentCapabilities: {},
    }))
    .onRequest(acp.methods.agent.session.new, () => ({ sessionId: 'native-session-1' }))
    .onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => {
      const permission = await client.request(acp.methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { toolCallId: 'tool-1', title: 'Write a file' },
        options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }],
      });
      assert.deepEqual(permission, { outcome: { outcome: 'selected', optionId: 'allow' } });
      return { stopReason: 'end_turn' };
    });
  agent.connect(agentStream);

  const client = await AcpClient.connect({
    stream: clientStream,
    onSessionUpdate: () => {},
    onPermissionRequest: async () => {
      await new Promise((resolve) => setTimeout(resolve, 45));
      return { outcome: { outcome: 'selected', optionId: 'allow' } };
    },
    requestTimeoutMs: 20,
  });
  const session = await client.newSession({ cwd: '/tmp/exec-worktree', mcpServers: [] });
  const result = await client.prompt({
    sessionId: session.sessionId,
    prompt: [{ type: 'text', text: 'Wait for my approval.' }],
  });

  assert.equal(result.stopReason, 'end_turn');
  client.close();
});

test('ACP rejects an unknown client request with method-not-found', async () => {
  const [clientStream, agentStream] = streamPair();
  const agent = acp
    .agent({ name: 'unknown-request fixture agent' })
    .onRequest(acp.methods.agent.initialize, ({ params }) => ({
      protocolVersion: params.protocolVersion,
      agentCapabilities: {},
    }))
    .onRequest(acp.methods.agent.session.new, () => ({ sessionId: 'native-session-1' }))
    .onRequest(acp.methods.agent.session.prompt, async ({ client }) => {
      await assert.rejects(
        client.request('vendor/unsupported_request', {}),
        (error: unknown) => error instanceof acp.RequestError && error.code === -32601,
      );
      return { stopReason: 'end_turn' };
    });
  agent.connect(agentStream);

  const client = await AcpClient.connect({
    stream: clientStream,
    onSessionUpdate: () => {},
    onPermissionRequest: async () => ({ outcome: { outcome: 'cancelled' } }),
  });
  const session = await client.newSession({ cwd: '/tmp/exec-worktree', mcpServers: [] });
  const result = await client.prompt({
    sessionId: session.sessionId,
    prompt: [{ type: 'text', text: 'Exercise the fallback.' }],
  });

  assert.equal(result.stopReason, 'end_turn');
  client.close();
});

test('ACP stops reading native updates while a durable notification handler is backpressured', async () => {
  const [clientStream, agentStream] = streamPair();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const observed: string[] = [];
  const agent = acp
    .agent({ name: 'backpressure fixture agent' })
    .onRequest(acp.methods.agent.initialize, ({ params }) => ({
      protocolVersion: params.protocolVersion,
      agentCapabilities: {},
    }))
    .onRequest(acp.methods.agent.session.new, () => ({ sessionId: 'native-session-1' }))
    .onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => {
      await client.notify(acp.methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tool-1',
          title: 'First tool',
        },
      });
      await client.notify(acp.methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tool-2',
          title: 'Second tool',
        },
      });
      return { stopReason: 'end_turn' };
    });
  agent.connect(agentStream);

  const client = await AcpClient.connect({
    stream: clientStream,
    onSessionUpdate: async (notification) => {
      const update = notification.update;
      if (update.sessionUpdate !== 'tool_call') return;
      observed.push(update.toolCallId);
      if (update.toolCallId === 'tool-1') await gate;
    },
    onPermissionRequest: async () => ({ outcome: { outcome: 'cancelled' } }),
  });
  const session = await client.newSession({ cwd: '/tmp/exec-worktree', mcpServers: [] });
  const prompt = client.prompt({
    sessionId: session.sessionId,
    prompt: [{ type: 'text', text: 'Use two tools.' }],
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(observed, ['tool-1']);
  release();
  await prompt;
  assert.deepEqual(observed, ['tool-1', 'tool-2']);
  client.close();
});

test('ACP child output remains paused until every admitted notification is released', () => {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: () => boolean;
    pid: number;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  child.pid = 44;
  const process = new AcpChildProcess({
    command: 'fixture-acp-agent',
    args: [],
    cwd: '/tmp',
    logTag: 'fixture',
    log: () => {},
    spawnFn: () => child as never,
  });

  process.pauseOutput();
  process.pauseOutput();
  assert.equal(child.stdout.isPaused(), true);
  process.resumeOutput();
  assert.equal(child.stdout.isPaused(), true);
  process.resumeOutput();
  assert.equal(child.stdout.isPaused(), false);

  child.emit('exit', 0, null);
});
