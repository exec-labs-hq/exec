import assert from 'node:assert/strict';
import test from 'node:test';
import { AdapterError, type CreateSessionRequest } from '../src/harness-host/adapter.js';
import { parseCustomMcpConfig, customMcpForSession, shellCommand } from '../src/harness-host/mcp/customMcpConfig.js';
import { customAcpMcp, customClaudeMcp, customCodexMcp, customOpenCodeServers } from '../src/harness-host/mcp/customMcpShapes.js';
import { execMcpForSession } from '../src/harness-host/mcp/execMcpForSession.js';
import { decodeHostFrame } from '../src/harness-host/codec.js';

const local = { name: 'Documentation', type: 'stdio', command: '/usr/bin/example',
  args: ['--safe'], env: { API_KEY: 'private-example-value' } };
const remote = { name: 'Knowledge', type: 'http', url: 'https://example.com/mcp',
  headers: { Authorization: 'Bearer private-example-value' } };
const config = JSON.stringify([local, remote]);
const request: CreateSessionRequest = { sessionId: 'chat', threadId: 'thread', bindingGeneration: 1,
  worktreePath: '/tmp/worktree', customMcpConfig: config };

test('private configuration preserves executable arguments and server-specific secrets', () => {
  assert.deepEqual(parseCustomMcpConfig(config), [local, remote]);
  assert.deepEqual(parseCustomMcpConfig(undefined), []);
  assert.deepEqual(parseCustomMcpConfig('[]'), []);
  assert.deepEqual(customClaudeMcp(request), {
    Documentation: { type: 'stdio', command: local.command, args: local.args, env: local.env },
    Knowledge: { type: 'http', url: remote.url, headers: remote.headers },
  });
  assert.deepEqual(customCodexMcp(request), { mcp_servers: {
    Documentation: { command: local.command, args: local.args, env: local.env },
    Knowledge: { url: remote.url, http_headers: remote.headers },
  } });
});

test('OpenCode servers are shaped for its private API and restricted sessions are refused', () => {
  assert.deepEqual(customOpenCodeServers(request), [
    { name: 'Documentation',
      config: { type: 'local', command: [local.command, ...local.args], environment: local.env } },
    { name: 'Knowledge', config: { type: 'remote', url: remote.url, headers: remote.headers, oauth: false } },
  ]);
  assert.deepEqual(customOpenCodeServers({ ...request, customMcpConfig: undefined }), []);
  assert.throws(() => customOpenCodeServers({ ...request, filePolicy: 'read_only' }), AdapterError);
});

test('ACP transports receive exact stdio descriptors and explicitly refuse remote servers', () => {
  const onlyLocal = { ...request, customMcpConfig: JSON.stringify([local]) };
  for (const harness of ['kimi_code', 'copilot', 'grok_build', 'antigravity_cli', 'cursor', 'muse_code', 'hermes', 'omp']) {
    assert.deepEqual(customAcpMcp(onlyLocal, harness), [{ name: local.name, command: local.command,
      args: local.args, env: [{ name: 'API_KEY', value: 'private-example-value' }] }]);
    assert.throws(() => customAcpMcp(request, harness), unsupported);
  }
});

test('restricted sessions and unsupported harnesses refuse configuration before first-party launch', () => {
  for (const change of [{ sessionMode: 'tool_free_output' as const },
    { sessionMode: 'canvas_scoped' as const }, { filePolicy: 'read_only' as const }]) {
    assert.throws(() => execMcpForSession({ ...request, ...change }, 'claude_code'), safeError);
  }
  for (const harness of ['pi', 'unknown']) {
    assert.throws(() => customMcpForSession(request, harness), unsupported);
  }
  // Ordinary interactive chats receive a first-party token too; native admission
  // excludes worker provenance rather than treating token presence as a worker.
  assert.deepEqual(customMcpForSession({ ...request, mcpToken: 'OwnedCapability' }, 'codex'), [local, remote]);
});

test('reserved, ambiguous, oversized, secret-bearing and malformed input fails with fixed copy', () => {
  const malformed: unknown[] = [null, 42, '', '{}', 'private-example-value',
    ' '.repeat(65_537), JSON.stringify(Array(17).fill(local)),
    ...['exec', 'EXEC', 'exec_other', 'Exec-canvas-test', 'bad.name', '9name', '__proto__']
      .map((name) => JSON.stringify([{ ...local, name }])),
    JSON.stringify([local, { ...local, name: 'documentation' }]),
    JSON.stringify([{ ...local, extra: 'private-example-value' }]),
    JSON.stringify([{ ...local, args: ['private\nexample'] }]),
    JSON.stringify([{ ...local, command: '/bin/sh', args: ['-c', 'private-example-value'] }]),
    JSON.stringify([{ ...local, args: ['private\u0085example'] }]),
    JSON.stringify([{ ...local, env: { EXEC_MCP_TOKEN: 'private-example-value' } }]),
    JSON.stringify([{ ...local, env: { 'bad-name': 'private-example-value' } }]),
    JSON.stringify([{ ...local, command: 'x'.repeat(4097) }]),
    JSON.stringify([{ ...local, args: Array(129).fill('arg') }]),
    JSON.stringify([{ ...local, env: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`KEY_${i}`, 'value'])) }]),
    ...['http://example.com/mcp', 'ftp://localhost/mcp', 'https://user:password@example.com/mcp',
      'https://example.com/mcp#fragment'].map((url) => JSON.stringify([{ ...remote, url }])),
    JSON.stringify([{ ...remote, headers: { Authorization: 'private', authorization: 'other' } }]),
    JSON.stringify([{ ...remote, headers: { 'bad header': 'private-example-value' } }]),
    JSON.stringify([{ ...remote, headers: { Authorization: 'private\rexample' } }]),
  ];
  for (const value of malformed) assert.throws(() => parseCustomMcpConfig(value), safeError);
  for (const url of ['http://localhost:1234/mcp', 'http://127.0.0.1/mcp', 'http://127.9.8.7/mcp', 'http://[::1]/mcp']) {
    assert.equal(parseCustomMcpConfig(JSON.stringify([{ ...remote, url }]))[0]?.type, 'http');
  }
});

test('codec validates create/resume private config without returning credentials on errors', () => {
  for (const op of ['session.create', 'session.resume']) {
    const payload = { op, sessionId: 'chat', threadId: 'thread', harnessId: 'codex',
      worktreePath: '/tmp/worktree', ...(op === 'session.resume' ? { nativeSessionId: 'native' } : {}),
      customMcpConfig: config };
    assert.equal(decodeHostFrame(JSON.stringify({ t: 'request', id: 'r', payload })).ok, true);
    const bad = decodeHostFrame(JSON.stringify({ t: 'request', id: 'r', payload: {
      ...payload, customMcpConfig: 'private-example-value',
    } }));
    assert.equal(bad.ok, false);
    assert.ok(!JSON.stringify(bad).includes('private-example-value'));
  }
});

function safeError(error: unknown): boolean {
  assert.ok(error instanceof AdapterError);
  assert.equal(error.code, 'invalid_request');
  assert.ok(!error.message.includes('private-example-value'));
  return true;
}

function unsupported(error: unknown): boolean {
  return error instanceof AdapterError && error.code === 'unsupported_capability';
}

test('inline shell scripts are refused without blocking arguments that belong to a script', () => {
  const refused: [string, string[]][] = [
    ['sh', ['-c', 'echo']], ['/bin/bash', ['-lc', 'echo']], ['zsh', ['-o', 'errexit', '-c', 'echo']],
    ['BASH.EXE', ['-c', 'echo']], ['cmd', ['/d', '/c', 'echo']], ['pwsh', ['-NoProfile', '-Command', 'echo']],
  ];
  for (const [command, args] of refused) assert.equal(shellCommand(command, args), true, `${command} ${args}`);
  const allowed: [string, string[]][] = [
    ['bash', ['run.sh', '-config']], ['sh', ['--', '-c']], ['bash', ['--norc', 'run.sh']],
    ['pwsh', ['-ExecutionPolicy', 'Bypass', '-File', 'run.ps1']], ['npx', ['-c', 'x']],
  ];
  for (const [command, args] of allowed) assert.equal(shellCommand(command, args), false, `${command} ${args}`);
});
