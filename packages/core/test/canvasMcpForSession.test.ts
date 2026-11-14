import assert from 'node:assert/strict';
import test from 'node:test';
import { execMcpForSession } from '../src/harness-host/mcp/execMcpForSession.js';
import { execMcpFromEnv } from '../src/harness-host/mcp/execMcpServer.js';

const request = { sessionId: '1b09ad12-f2e0-4c39-861e-67a642207a21',
  worktreePath: '/private/tmp/canvas', mcpToken: 'SyntheticSessionCapability_123' };
const env = { EXEC_MCP_COMMAND: '/private/tmp/exec-mcp', EXEC_MCP_SOCKET: '/private/tmp/mcp.sock' };
const agents = ['codex', 'claude_code', 'copilot', 'kimi_code', 'grok_build',
  'opencode', 'antigravity_cli', 'cursor', 'muse_code', 'hermes', 'omp'];

test('every supported Canvas adapter receives its exact request grant and unique scope', () => {
  for (const harnessId of agents) {
    const server = execMcpForSession({ ...request, sessionMode: 'canvas_scoped' }, harnessId, env);
    assert.equal(server?.harnessId, harnessId);
    assert.equal(server?.token, request.mcpToken);
    assert.equal(server?.workspacePath, request.worktreePath);
    assert.equal(server?.name, `exec-canvas-${request.sessionId}`);
    assert.equal(server?.canvasOnly, true);
  }
});

test('ordinary and tool-free session descriptor behavior is preserved', () => {
  assert.deepEqual(execMcpForSession(request, 'codex', env), execMcpFromEnv(env,
    { workspacePath: request.worktreePath, harnessId: 'codex', token: request.mcpToken }));
  assert.equal(execMcpForSession({ ...request, sessionMode: 'tool_free_output' }, 'codex', env), null);
  assert.equal(execMcpForSession(request, 'codex', {}), undefined);
});

test('Canvas admission cannot proceed with an absent explicit grant or stub', () => {
  for (const mcpToken of [undefined, '', 'invalid token']) {
    assert.throws(() => execMcpForSession({ ...request, mcpToken, sessionMode: 'canvas_scoped' }, 'codex', env),
      error => error instanceof Error && 'code' in error && error.code === 'invalid_request');
  }
  assert.throws(() => execMcpForSession({ ...request, sessionMode: 'canvas_scoped' }, 'codex', {}),
    error => error instanceof Error && 'code' in error && error.code === 'unsupported_capability');
});
