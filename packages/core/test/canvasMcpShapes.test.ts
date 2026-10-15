import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acpMcpServers, claudeMcpServers, codexMcpArgs, openCodeMcpConfig,
  browserToolDeveloperInstructions,
} from '../src/harness-host/mcp/execMcpServer.js';

// Existing exports accept this trusted additive descriptor even before the fix.
// Their old behavior supplies the wrong name, mode and guidance: behavioral RED.
const server = {
  command: '/Applications/Exec.app/Contents/MacOS/exec-mcp',
  socket: '/private/tmp/exec-mcp-test.sock',
  name: 'exec-canvas-1b09ad12-f2e0-4c39-861e-67a642207a21',
  canvasOnly: true as const,
  token: 'SyntheticScopedToken_123',
};

test('ACP and Claude retain exact scoped server name, argv and child-only token', () => {
  const acp = acpMcpServers(server)[0]!;
  assert.equal(acp.name, server.name);
  assert.deepEqual(acp.args, ['--canvas-only']);
  assert.equal(acp.env.find(entry => entry.name === 'EXEC_MCP_TOKEN')?.value, server.token);
  const claude = claudeMcpServers(server);
  assert.deepEqual(Object.keys(claude), [server.name]);
  assert.deepEqual(claude[server.name]!.args, ['--canvas-only']);
  assert.equal(claude[server.name]!.env.EXEC_MCP_TOKEN, server.token);
  assert.ok(!JSON.stringify([acp.args, claude[server.name]!.args]).includes(server.token));
});

test('Codex scopes overrides by unique name without putting the token in argv', () => {
  const args = codexMcpArgs(server);
  assert.ok(args.includes(`mcp_servers.${server.name}.args=["--canvas-only"]`));
  assert.ok(args.includes(`mcp_servers.${server.name}.required=true`));
  assert.ok(args.every(arg => !arg.includes('mcp_servers.exec.')));
  assert.ok(args.some(arg => arg.includes('EXEC_MCP_TOKEN')));
  assert.ok(!args.join(' ').includes(server.token));
});

test('OpenCode scoped config preserves existing content and exposes tools directly', () => {
  const other = { type: 'remote', url: 'https://example.com/mcp' };
  const existing = { model: 'native-model', mcp: { servers: { other } } };
  const config = JSON.parse(openCodeMcpConfig(server, JSON.stringify(existing))!);
  assert.equal(config.model, existing.model);
  assert.deepEqual(config.mcp.servers.other, other);
  assert.deepEqual(Object.keys(config.mcp.servers), ['other', server.name]);
  assert.deepEqual(config.mcp.servers[server.name].command, [server.command, '--canvas-only']);
  assert.equal(config.mcp.servers[server.name].codemode, false);
  assert.equal(config.mcp.servers[server.name].environment.EXEC_MCP_TOKEN, server.token);
});

test('OpenCode refuses malformed or colliding Canvas setup before vendor startup', () => {
  for (const existing of ['{invalid', '[]', '{"mcp":[]}', '{"mcp":{"servers":[]}}',
    JSON.stringify({ mcp: { servers: { [server.name]: { type: 'remote' } } } })]) {
    assert.throws(() => openCodeMcpConfig(server, existing), error =>
      typeof error === 'object' && error !== null && 'code' in error && error.code === 'invalid_request');
  }
});

test('Canvas guidance names its server and does not attach ordinary browser tools', () => {
  const instructions = browserToolDeveloperInstructions(server);
  assert.ok(instructions.includes(server.name));
  assert.match(instructions, /canvas_list or canvas_open first/);
  assert.match(instructions, /canvas_render_jsx/);
  assert.doesNotMatch(instructions, /browser_|built-in browser/);
});
