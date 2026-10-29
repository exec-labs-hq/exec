import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { Options, Query, McpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import type * as acp from '@agentclientprotocol/sdk';
import { AdapterError, type CreateSessionRequest, type HarnessAdapter } from '../src/harness-host/adapter.js';
import { ClaudeCodeAdapter } from '../src/harness-host/packs/claude_code/index.js';
import { CodexAdapter } from '../src/harness-host/packs/codex/index.js';
import { OpenCodeAdapter } from '../src/harness-host/packs/opencode/index.js';
import { CopilotAdapter } from '../src/harness-host/packs/copilot/index.js';
import { GrokBuildAdapter } from '../src/harness-host/packs/grok_build/index.js';
import { KimiCodeAdapter } from '../src/harness-host/packs/kimi_code/index.js';
import { HarnessHost } from '../src/harness-host/host.js';
import { ChildProcessChannel, type SpawnFn } from '../src/harness-host/transport/childProcessChannel.js';
import type { JsonRpcChannel } from '../src/harness-host/transport/jsonRpc.js';

const secret = 'private-custom-mcp-value';
const server = { name: 'Knowledge', type: 'stdio', command: '/usr/bin/fixture',
  args: ['--example'], env: { API_KEY: secret } };
const request: CreateSessionRequest = { sessionId: 'chat', threadId: 'thread', bindingGeneration: 1,
  worktreePath: '/tmp/worktree', customMcpConfig: JSON.stringify([server]) };

class CodexReplay implements JsonRpcChannel {
  readonly requests: Array<{ id?: number; method?: string; params?: Record<string, unknown> }> = [];
  private handler?: (line: string) => void;
  private readonly results = new Map<string, unknown>();
  failStart = false;
  failureMethod = 'thread/start';

  constructor() {
    const lines = readFileSync(join(import.meta.dirname, 'golden/codex/handshake.ndjson'), 'utf8').trim().split('\n');
    for (const line of lines) {
      const frame = JSON.parse(line);
      if (frame.id === 1 && frame.result) this.results.set('initialize', frame.result);
      if (frame.id === 2 && frame.result) {
        this.results.set('thread/start', frame.result);
        this.results.set('thread/resume', frame.result);
      }
      if (frame.id === 3 && frame.result) this.results.set('model/list', frame.result);
    }
  }

  write(line: string): void {
    const frame = JSON.parse(line);
    this.requests.push(frame);
    if (frame.id === undefined) return;
    this.handler?.(JSON.stringify({ id: frame.id, ...(this.failStart && frame.method === this.failureMethod
      ? { error: { code: -32603, message: secret } }
      : { result: this.results.get(frame.method) ?? {} }) }));
  }
  onLine(handler: (line: string) => void): void { this.handler = handler; }
  onExit(): void {}
  log(): void {}
}

for (const operation of ['create', 'resume'] as const) {
  test(`Codex ${operation} delivers credentials only in the private thread request`, async () => {
    const channel = new CodexReplay();
    const adapter = new CodexAdapter({ emit: () => undefined, channelFactory: () => channel });
    const ready = operation === 'create' ? await adapter.create(request)
      : await adapter.resume({ ...request, nativeSessionId: 'native' });
    try {
      const params = channel.requests.find((frame) => frame.method === `thread/${operation === 'create' ? 'start' : 'resume'}`)?.params;
      assert.deepEqual(params?.config, { mcp_servers: {
        Knowledge: { command: server.command, args: server.args, env: server.env },
      } });
      assert.equal(params?.cwd, request.worktreePath);
      assert.equal(channel.requests.filter((frame) => JSON.stringify(frame).includes(secret)).length, 1);
    } finally { await adapter.close(ready.session); }
  });

  test(`Claude ${operation} preserves first-party tools and isolates custom server environment`, async () => {
    let captured: Options | undefined;
    let attached: Record<string, McpServerConfig> | undefined;
    const claudeRequest = { ...request, customMcpConfig: JSON.stringify([server,
      { name: 'Remote', type: 'http', url: 'https://example.com/mcp', headers: { Authorization: secret } }]) };
    const adapter = new ClaudeCodeAdapter({
      emit: () => undefined, executablePath: '/usr/bin/claude',
      queryFactory: ({ options }) => {
        assert.ok(options);
        captured = options;
        return {
          initializationResult: async () => ({ commands: [], models: [] }),
          setMcpServers: async (servers: Record<string, McpServerConfig>) => {
            assert.deepEqual(options.mcpServers, {}, 'initial SDK configuration must stay credential-free');
            attached = servers;
            return { added: Object.keys(servers), removed: [], errors: {} };
          },
          mcpServerStatus: async () => Object.keys(attached ?? {}).map((name) => ({ name, status: 'connected' })),
          async *[Symbol.asyncIterator]() {
            yield { type: 'system', subtype: 'init', session_id: options.resume ?? options.sessionId ?? 'native', model: 'model' };
            await new Promise(() => undefined);
          },
          close: () => undefined, interrupt: async () => undefined,
        } as unknown as Query;
      },
    });
    const previous = process.env.EXEC_MCP_COMMAND;
    process.env.EXEC_MCP_COMMAND = '/Applications/Exec.app/exec-mcp';
    try {
      const ready = operation === 'create' ? await adapter.create(claudeRequest)
        : await adapter.resume({ ...claudeRequest, nativeSessionId: 'native' });
      try {
        assert.deepEqual(captured?.mcpServers, {});
        assert.ok(!JSON.stringify(captured?.mcpServers).includes(secret));
        assert.deepEqual(attached?.Knowledge,
          { type: 'stdio', command: server.command, args: server.args, env: server.env });
        assert.ok(attached?.exec);
        assert.deepEqual(attached?.Remote,
          { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: secret } });
        assert.equal(captured?.env?.API_KEY, undefined);
        assert.ok(captured?.stderr, 'custom provider diagnostics must not reach logs');
      } finally { await adapter.close(ready.session); }
    } finally {
      if (previous === undefined) delete process.env.EXEC_MCP_COMMAND;
      else process.env.EXEC_MCP_COMMAND = previous;
    }
  });

  test(`OpenCode ${operation} keeps saved credentials out of its arguments and environment`, async () => {
    let captured: { args: readonly string[]; env?: NodeJS.ProcessEnv } | undefined;
    const spawnFn: SpawnFn = (_command, args, options) => {
      captured = { args, env: options.env };
      throw new Error(secret);
    };
    const adapter = new OpenCodeAdapter({ emit: () => undefined, spawnFn });
    const opening = operation === 'create' ? adapter.create(request)
      : adapter.resume({ ...request, nativeSessionId: 'native' });
    await assert.rejects(opening, (error: unknown) => error instanceof AdapterError && !error.message.includes(secret));
    assert.ok(captured);
    // Every MCP child OpenCode starts inherits this environment, so a saved credential here
    // would reach every other server. Saved servers are attached through the private API.
    assert.ok(!JSON.stringify(captured).includes(secret));
    assert.equal(captured.env?.API_KEY, undefined);
  });
}

test('Codex startup errors cannot echo private server configuration to the renderer', async () => {
  const channel = new CodexReplay();
  channel.failStart = true;
  const adapter = new CodexAdapter({ emit: () => undefined, channelFactory: () => channel });
  await assert.rejects(adapter.create(request), (error: unknown) =>
    error instanceof AdapterError && !error.message.includes(secret));
});

test('Codex runtime errors cannot echo private provider credentials', async () => {
  const channel = new CodexReplay();
  const events: unknown[] = [];
  const adapter = new CodexAdapter({ emit: (_id, event) => events.push(event), channelFactory: () => channel });
  const ready = await adapter.create(request);
  channel.failStart = true;
  channel.failureMethod = 'turn/start';
  try {
    await assert.rejects(adapter.send(ready.session, 'Owned fixture prompt'), (error: unknown) =>
      error instanceof AdapterError && !error.message.includes(secret));
    assert.ok(!JSON.stringify(events).includes(secret));
  } finally { await adapter.close(ready.session); }
});

test('Codex process arguments and environment do not contain custom provider credentials', async () => {
  let captured: { args: readonly string[]; env?: NodeJS.ProcessEnv } | undefined;
  const adapter = new CodexAdapter({ emit: () => undefined, spawnFn: (_command, args, options) => {
    captured = { args, env: options.env };
    throw new Error('stop after capturing launch');
  } });
  await adapter.create(request).catch(() => undefined);
  assert.ok(captured);
  assert.ok(!JSON.stringify(captured).includes(secret));
});

for (const kind of ['copilot', 'grok_build', 'kimi_code'] as const) {
  test(`${kind} create/resume forwards custom stdio servers through ACP`, async () => {
    const calls: Array<acp.NewSessionRequest | acp.ResumeSessionRequest> = [];
    const options = { emit: () => undefined, connectionFactory: async () => ({
      client: {
        newSession: async (value: acp.NewSessionRequest) => {
          calls.push(value); return { sessionId: 'native', configOptions: [] };
        },
        resumeSession: async (value: acp.ResumeSessionRequest) => {
          calls.push(value); return { configOptions: [] };
        },
        setConfigOption: async () => ({ configOptions: [] }),
        prompt: async () => ({ stopReason: 'end_turn' as const }),
        cancel: async () => undefined, close: () => undefined,
      }, close: async () => undefined,
    }) };
    const adapter: HarnessAdapter = kind === 'copilot' ? new CopilotAdapter(options)
      : kind === 'grok_build' ? new GrokBuildAdapter(options) : new KimiCodeAdapter(options);
    const created = await adapter.create(request);
    await adapter.close(created.session);
    const resumed = await adapter.resume({ ...request, nativeSessionId: 'native' });
    await adapter.close(resumed.session);
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.ok(call.mcpServers, 'resumed sessions must receive the same explicit server set');
      assert.deepEqual(call.mcpServers.find((entry) => entry.name === server.name),
        { name: server.name, command: server.command, args: server.args,
          env: [{ name: 'API_KEY', value: secret }] });
    }
  });
}

test('private child diagnostics cannot retain provider secrets', async () => {
  const logs: string[] = [];
  const child = new ChildProcessChannel({ command: process.execPath,
    args: ['-e', 'process.stderr.write(process.env.PRIVATE_PROBE);'], cwd: '/tmp',
    env: { PRIVATE_PROBE: secret }, logTag: 'private-fixture', privateDiagnostics: true,
    log: (line) => logs.push(line) });
  await new Promise<void>((resolve) => child.onExit(() => resolve()));
  child.log(secret);
  await child.close();
  assert.ok(logs.some((line) => line.includes('diagnostic output')));
  assert.ok(!logs.join('\n').includes(secret));
});

for (const operation of ['create', 'resume'] as const) {
  test(`Host ${operation} forwards private config without publishing it in responses or diagnostics`, async () => {
    const channel = new CodexReplay();
    const frames: unknown[] = [];
    const diagnostics: unknown[] = [];
    const adapter = new CodexAdapter({ emit: () => undefined, channelFactory: () => channel });
    const host = new HarnessHost({ hostVersion: 'test', adapters: [adapter],
      transport: { send: (frame) => { frames.push(frame); }, log: (line) => diagnostics.push(line) },
      sessionOperationRecorder: { sessionOperation: (value) => diagnostics.push(value) } });
    try {
      await host.handleLine(JSON.stringify({ t: 'request', id: 'open', payload: {
        op: `session.${operation}`, sessionId: request.sessionId, threadId: request.threadId,
        harnessId: 'codex', worktreePath: request.worktreePath, customMcpConfig: request.customMcpConfig,
        ...(operation === 'resume' ? { nativeSessionId: 'native' } : {}),
      } }));
      assert.ok(channel.requests.some((frame) => (JSON.stringify(frame.params?.config) ?? '').includes(secret)));
      assert.ok(frames.some((frame) => JSON.stringify(frame).includes('session.ready')));
      assert.ok(!JSON.stringify({ frames, diagnostics }).includes(secret));
      assert.ok(!JSON.stringify({ frames, diagnostics }).includes('customMcpConfig'));
    } finally { await host.shutdown(); }
  });
}
