import assert from 'node:assert/strict';
import test from 'node:test';

import { execMcpForSession } from '../src/harness-host/mcp/execMcpForSession.js';
import { acpMcpServers, browserToolDeveloperInstructions } from '../src/harness-host/mcp/execMcpServer.js';

const env = { EXEC_MCP_COMMAND: '/private/tmp/exec-mcp', EXEC_MCP_SOCKET: '/private/tmp/mcp.sock' };
const request = {
  sessionId: '1b09ad12-f2e0-4c39-861e-67a642207a21',
  worktreePath: '/private/tmp/worktree',
  mcpToken: 'SyntheticSessionCapability_123',
};

test('Antigravity ordinary chats avoid the saved exec server name and retain their private descriptor', () => {
  const server = execMcpForSession(request, 'antigravity_cli', env)!;
  assert.ok(server);
  assert.match(server.name ?? '', /^exec_[a-f0-9]{24}$/);
  assert.equal(server.token, request.mcpToken);
  assert.equal(server.workspacePath, request.worktreePath);
  assert.equal(server.socket, env.EXEC_MCP_SOCKET);
  assert.equal(server.canvasOnly, undefined);
  assert.equal(acpMcpServers(server)[0]?.name, server.name);
  assert.equal(acpMcpServers(server)[0]?.env.find(row => row.name === 'EXEC_MCP_TOKEN')?.value,
    request.mcpToken);
  assert.equal(execMcpForSession(request, 'antigravity_cli', env)?.name, server.name);
  assert.notEqual(execMcpForSession({ ...request, sessionId: 'another-chat' }, 'antigravity_cli', env)?.name,
    server.name);
});

test('ordinary browser guidance names the server actually attached to the session', () => {
  const text = browserToolDeveloperInstructions({ name: 'exec_123', command: env.EXEC_MCP_COMMAND });
  assert.ok(text.includes('`exec_123` MCP server'));
});

test('the Antigravity collision fix preserves scoped, tool-free, missing and other-vendor descriptors', () => {
  assert.equal(execMcpForSession({ ...request, sessionMode: 'canvas_scoped' }, 'antigravity_cli', env)?.name,
    `exec-canvas-${request.sessionId}`);
  assert.equal(execMcpForSession({ ...request, sessionMode: 'tool_free_output' }, 'antigravity_cli', env), null);
  assert.equal(execMcpForSession(request, 'antigravity_cli', {}), undefined);
  assert.equal(execMcpForSession(request, 'codex', env)?.name, undefined);
});

test('Copilot HTTP descriptors also avoid a saved exec server with the same name', () => {
  const server = execMcpForSession(request, 'copilot', env);
  assert.match(server?.name ?? '', /^exec_[a-f0-9]{24}$/);
  assert.equal(server?.token, request.mcpToken);
});

for (const harnessId of ['antigravity_cli', 'copilot']) {
  test(`${harnessId} retains conversation identity on resume while refreshing credentials`, () => {
    const first = execMcpForSession(request, harnessId, env)!;
    const resumed = execMcpForSession({
      ...request, mcpToken: 'FreshConversationCapability_456',
    }, harnessId, env)!;
    assert.equal(resumed.name, first.name);
    assert.equal(resumed.token, 'FreshConversationCapability_456');
    assert.notEqual(resumed.token, first.token);
    assert.equal(acpMcpServers(resumed)[0]?.env.find(row => row.name === 'EXEC_MCP_TOKEN')?.value,
      resumed.token);
  });
}
