import assert from 'node:assert/strict';
import test from 'node:test';
import { canvasMcpServer } from '../src/harness-host/mcp/canvasMcpServer.js';
import { execMcpChildEnvironment } from '../src/harness-host/mcp/execMcpServer.js';

const env = { EXEC_MCP_COMMAND: '/private/tmp/exec-mcp', EXEC_MCP_SOCKET: '/private/tmp/test.sock',
  EXEC_MCP_TOKEN: 'AmbientCapabilityMustNotBeUsed' };
const sessionA = '1b09ad12-f2e0-4c39-861e-67a642207a21';
const sessionB = '1b09ad12-f2e0-4c39-861e-67a642207a22';
const options = { token: 'ScopedCapability_123', workspacePath: '/private/tmp/worktree', harnessId: 'codex' };
const invalid = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'invalid_request';

test('same-worktree native sessions have distinct server names and explicit grants', () => {
  const a = canvasMcpServer(sessionA, options, env);
  const b = canvasMcpServer(sessionB, { ...options, token: 'SecondScopedCapability_123' }, env);
  assert.equal(a.name, `exec-canvas-${sessionA}`);
  assert.equal(b.name, `exec-canvas-${sessionB}`);
  assert.notEqual(a.name, b.name);
  assert.equal(a.canvasOnly, true);
  assert.equal(execMcpChildEnvironment(a).EXEC_MCP_TOKEN, options.token);
  assert.equal(execMcpChildEnvironment(b).EXEC_MCP_TOKEN, 'SecondScopedCapability_123');
  assert.equal(a.token, options.token);
  assert.notEqual(a.token, env.EXEC_MCP_TOKEN);
});

test('invalid or missing explicit grant never uses an ambient capability', () => {
  for (const token of ['', 'spaces forbidden', 'x'.repeat(257), 'bad\nline', '你好']) {
    assert.throws(() => canvasMcpServer(sessionA, { ...options, token }, env), invalid);
  }
  assert.throws(() => canvasMcpServer(sessionA, { ...options, token: undefined as unknown as string }, env), invalid);
});

test('non-native UUIDs and malformed identities fail before construction', () => {
  for (const sessionId of ['', 'chosen-server-name', sessionA.toUpperCase(), sessionA.replaceAll('-', '')]) {
    assert.throws(() => canvasMcpServer(sessionId, options, env), invalid);
  }
  for (const change of [{ workspacePath: 'relative' }, { workspacePath: '/bad\npath' },
    { workspacePath: '/'+ 'é'.repeat(2048) }, { harnessId: '' }, { projectId: 'x'.repeat(513) }]) {
    assert.throws(() => canvasMcpServer(sessionA, { ...options, ...change }, env), invalid);
  }
});

test('absent validated stub reports unavailable tools rather than a tokenless descriptor', () => {
  for (const command of [undefined, 'exec-mcp', '/bad\npath']) {
    assert.throws(() => canvasMcpServer(sessionA, options, { ...env, EXEC_MCP_COMMAND: command }), error =>
      error instanceof Error && 'code' in error && error.code === 'unsupported_capability');
  }
});


test('runtime malformed identity values retain the contracted typed refusal', () => {
  for (const key of ['projectId', 'harnessId', 'workspacePath'] as const) {
    for (const value of [null, { length: 1 }, ['not-an-identity'], 42]) {
      const malformed = { ...options, [key]: value } as unknown as Parameters<typeof canvasMcpServer>[1];
      assert.throws(() => canvasMcpServer(sessionA, malformed, env), invalid);
    }
  }
});

test('runtime UUID values cannot coerce an object into a native session identity', () => {
  for (const value of [null, undefined, 42, { toString: () => sessionA }, [sessionA]]) {
    assert.throws(() => canvasMcpServer(value as unknown as string, options, env), invalid);
  }
});
