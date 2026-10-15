import type { OpenCodeConnection, OpenCodeLocalMcpConfig, OpenCodePrompt } from '../src/harness-host/transport/opencode.js';
import { OpenCodeAdapter } from '../src/harness-host/packs/opencode/index.js';

export const sessionId = '00000000-0000-4000-8000-000000000001';
export const name = `exec-canvas-${sessionId}`;
export const token = 'SyntheticCanvasGrant_20261010';
export const request = {
  sessionId, bindingGeneration: 1, threadId: 'thread', worktreePath: '/tmp/exec-canvas-fixture',
  sessionMode: 'canvas_scoped' as const, mcpToken: token,
};

export async function withStub<T>(run: () => Promise<T>): Promise<T> {
  const keys = ['EXEC_MCP_COMMAND', 'EXEC_MCP_SOCKET', 'EXEC_MCP_TOKEN', 'OPENCODE_CONFIG_CONTENT'];
  const before = keys.map(key => [key, process.env[key]] as const);
  process.env.EXEC_MCP_COMMAND = '/tmp/exec-mcp-fixture';
  process.env.EXEC_MCP_SOCKET = '/tmp/exec-mcp-fixture.sock';
  process.env.EXEC_MCP_TOKEN = 'SyntheticAmbientGrant';
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ unrelated: 'retained ordinary config' });
  try { return await run(); }
  finally {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

export function adapterFixture(attach?: (name: string, config: OpenCodeLocalMcpConfig) => Promise<void>) {
  const operations: string[] = [];
  const attached: Array<{ name: string; config: OpenCodeLocalMcpConfig }> = [];
  const prompts: OpenCodePrompt[] = [];
  const connection: OpenCodeConnection = {
    health: async () => ({ healthy: true }),
    createSession: async () => { operations.push('create'); return { id: 'native' }; },
    getSession: async id => ({ id }), deleteSession: async () => {}, listMessages: async () => [],
    listCommands: async () => [], listModels: async () => ({ providers: [], defaultModels: {} }),
    prompt: async (_id, body) => { prompts.push(body); }, command: async () => {},
    abort: async () => {}, respondPermission: async () => {}, events: async () => {},
    close: async () => { operations.push('close'); },
    ...(attach ? { attachMcp: async (name: string, config: OpenCodeLocalMcpConfig) => {
      operations.push('attach'); attached.push({ name, config }); await attach(name, config);
    } } : {}),
  };
  const adapter = new OpenCodeAdapter({ emit: () => {}, connectionFactory: async () => connection });
  return { adapter, operations, attached, prompts };
}
