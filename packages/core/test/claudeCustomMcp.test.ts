import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { McpServerConfig, Options, Query } from '@anthropic-ai/claude-agent-sdk';
import { AdapterError, type CreateSessionRequest } from '../src/harness-host/adapter.js';
import { ClaudeCodeAdapter } from '../src/harness-host/packs/claude_code/index.js';
import { attachClaudeCustomMcp } from '../src/harness-host/packs/claude_code/customMcp.js';

const secret = 'synthetic-private-configuration';
const request: CreateSessionRequest = { sessionId: 'chat', threadId: 'thread', bindingGeneration: 1,
  worktreePath: '/tmp', customMcpConfig: JSON.stringify([{ name: 'Knowledge', type: 'stdio',
    command: '/usr/bin/fixture', args: [], env: { API_KEY: secret } }]) };

for (const failure of ['throw', 'errors', 'missing', 'disconnected', 'duplicate', 'no-control'] as const) {
  test(`Claude custom attachment refuses ${failure} without exposing configuration`, async () => {
    const query = {
      setMcpServers: async (_servers: Record<string, McpServerConfig>) => {
        if (failure === 'throw') throw new Error(secret);
        return { added: failure === 'missing' ? [] : ['Knowledge'], removed: [],
          errors: failure === 'errors' ? { Knowledge: secret } : {} };
      },
      mcpServerStatus: async () => failure === 'duplicate'
        ? [{ name: 'Knowledge', status: 'connected' }, { name: 'Knowledge', status: 'connected' }]
        : [{ name: 'Knowledge', status: failure === 'disconnected' ? 'failed' : 'connected' }],
    } as Pick<Query, 'setMcpServers' | 'mcpServerStatus'>;
    if (failure === 'no-control') query.setMcpServers = undefined as never;
    await assert.rejects(attachClaudeCustomMcp(query, request, null), (error: unknown) =>
      error instanceof AdapterError && error.code === 'native_protocol_error' && !error.message.includes(secret));
  });
}

test('custom attachment failure closes its exact physical Claude child before returning', { timeout: 5000 }, async () => {
  let child: ChildProcess | undefined;
  let closes = 0;
  let end!: () => void;
  const ended = new Promise<void>((resolve) => { end = resolve; });
  const adapter = new ClaudeCodeAdapter({
    emit: () => undefined, executablePath: process.execPath,
    spawnFn: (_command, _args, options) => {
      child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], options);
      return child;
    },
    queryFactory: ({ options }) => {
      assert.deepEqual(options?.mcpServers, {});
      options?.spawnClaudeCodeProcess?.({ command: process.execPath, args: [], cwd: '/tmp',
        env: {}, signal: new AbortController().signal });
      return {
        initializationResult: async () => ({ commands: [], models: [] }),
        setMcpServers: async () => ({ added: [], removed: [], errors: { Knowledge: secret } }),
        mcpServerStatus: async () => [],
        async *[Symbol.asyncIterator]() {
          yield { type: 'system', subtype: 'init', session_id: options?.sessionId, model: 'fixture' };
          await ended;
        },
        close: () => { closes++; child?.kill('SIGTERM'); end(); },
      } as unknown as Query;
    },
  });
  try {
    await assert.rejects(adapter.create(request), (error: unknown) =>
      error instanceof Error && !error.message.includes(secret));
    assert.ok(child);
    assert.ok(child.exitCode !== null || child.signalCode !== null, 'physical exit precedes failed startup completion');
    assert.equal(closes, 1);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    end();
  }
});

test('custom attachment has a bounded deadline and refuses a canceled late spawn', async (context) => {
  let captured: Options | undefined;
  let entered!: () => void;
  const attaching = new Promise<void>((resolve) => { entered = resolve; });
  let rejectControl!: (error: Error) => void;
  const control = new Promise<never>((_resolve, reject) => { rejectControl = reject; });
  let closes = 0;
  const adapter = new ClaudeCodeAdapter({ emit: () => undefined, executablePath: process.execPath,
    queryFactory: ({ options }) => {
      captured = options;
      return {
        initializationResult: async () => ({ commands: [], models: [] }),
        setMcpServers: async () => { entered(); return control; },
        mcpServerStatus: async () => [],
        async *[Symbol.asyncIterator]() {
          yield { type: 'system', subtype: 'init', session_id: options?.sessionId, model: 'fixture' };
          await new Promise(() => undefined);
        },
        close: () => { closes++; rejectControl(new Error(secret)); },
      } as unknown as Query;
    } });
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const starting = adapter.create(request);
    const refusal = assert.rejects(starting, (error: unknown) =>
      error instanceof Error && !error.message.includes(secret));
    await attaching;
    context.mock.timers.tick(15_000);
    await Promise.race([refusal, setImmediate().then(() => {
      throw new Error('Custom attachment did not settle after its owning deadline');
    })]);
    assert.ok(closes >= 1);
    assert.throws(() => captured?.spawnClaudeCodeProcess?.({ command: process.execPath, args: [],
      cwd: '/tmp', env: {}, signal: new AbortController().signal }));
  } finally {
    context.mock.timers.reset();
  }
});
