/**
 * Exec's MCP server descriptor, the single source every agent receives.
 *
 * These pin the invariants the universal injection depends on: nothing is
 * attached unless execd provided the stub, and when it did, every vendor gets
 * the same stdio server with a path and nothing else (no port, no secret).
 * The one exception is a conversation's own capability, which travels in the
 * stub's environment and never in a command, an argument, or a config file.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  EXEC_MCP_SERVER_NAME,
  acpMcpServers,
  browserPromptPreamble,
  browserToolDeveloperInstructions,
  claudeMcpServers,
  codexMcpArgs,
  execMcpChildEnvironment,
  execMcpFromEnv,
} from '../src/harness-host/mcp/execMcpServer.js';

const STUB = '/Applications/Exec.app/Contents/MacOS/exec-mcp';
const SOCKET = '/Users/me/Library/Application Support/com.exec.app/mcp.sock';
const server = { command: STUB, socket: SOCKET };

test('execd provides the server through two documented variables', () => {
  assert.deepEqual(execMcpFromEnv({ EXEC_MCP_COMMAND: STUB, EXEC_MCP_SOCKET: SOCKET }), server);
  assert.deepEqual(execMcpFromEnv({ EXEC_MCP_COMMAND: STUB }), { command: STUB });
});

test('no server without an absolute, printable stub path', () => {
  assert.equal(execMcpFromEnv({}), undefined);
  assert.equal(execMcpFromEnv({ EXEC_MCP_COMMAND: '   ' }), undefined);
  assert.equal(execMcpFromEnv({ EXEC_MCP_COMMAND: 'exec-mcp' }), undefined);
  assert.equal(execMcpFromEnv({ EXEC_MCP_COMMAND: '/bin/exec\nmcp' }), undefined);
  assert.deepEqual(execMcpFromEnv({ EXEC_MCP_COMMAND: STUB, EXEC_MCP_SOCKET: 'relative.sock' }), { command: STUB });
});

test('every vendor shape is empty without a server', () => {
  assert.deepEqual(acpMcpServers(undefined), []);
  assert.deepEqual(claudeMcpServers(undefined), {});
  assert.deepEqual(codexMcpArgs(undefined), []);
  assert.deepEqual(execMcpChildEnvironment(undefined), {});
  assert.equal(browserToolDeveloperInstructions(undefined), '');
});

test('ACP agents receive one stdio server', () => {
  assert.deepEqual(acpMcpServers(server), [{
    name: EXEC_MCP_SERVER_NAME,
    command: STUB,
    args: [],
    env: [{ name: 'EXEC_MCP_SOCKET', value: SOCKET }],
  }]);
});

test('Claude receives the same stdio server through its SDK options', () => {
  assert.deepEqual(claudeMcpServers(server), {
    exec: { type: 'stdio', command: STUB, args: [], env: { EXEC_MCP_SOCKET: SOCKET } },
  });
});

// Codex asks before an unapproved MCP tool call through an elicitation, which
// Exec declines, so Codex reports every call as "user rejected MCP tool call".
test('Codex receives per-launch overrides; the socket travels by name', () => {
  assert.deepEqual(codexMcpArgs(server), [
    '--config', `mcp_servers.exec.command=${JSON.stringify(STUB)}`,
    '--config', 'mcp_servers.exec.args=[]',
    '--config', 'mcp_servers.exec.env_vars=["EXEC_MCP_SOCKET"]',
    '--config', 'mcp_servers.exec.default_tools_approval_mode="approve"',
  ]);
  assert.deepEqual(execMcpChildEnvironment(server), { EXEC_MCP_SOCKET: SOCKET });
});

test('no descriptor carries a port, a URL, or a bearer', () => {
  const everything = JSON.stringify([
    acpMcpServers(server),
    claudeMcpServers(server),
    codexMcpArgs(server),
  ]);
  assert.doesNotMatch(everything, /http|Bearer|Authorization|127\.0\.0\.1/);
});

test('the child environment carries the socket and nothing else', () => {
  assert.deepEqual(execMcpChildEnvironment({ command: STUB }), {});
  assert.deepEqual(Object.keys(execMcpChildEnvironment(server)), ['EXEC_MCP_SOCKET']);
});

test('a conversation capability reaches the stub environment by name and never an argument', () => {
  const token = 'AbC_-123xyz';
  const withToken = execMcpFromEnv({ EXEC_MCP_COMMAND: STUB, EXEC_MCP_SOCKET: SOCKET }, { token });
  assert.equal(execMcpChildEnvironment(withToken).EXEC_MCP_TOKEN, token);
  assert.equal(claudeMcpServers(withToken)[EXEC_MCP_SERVER_NAME]?.env.EXEC_MCP_TOKEN, token);
  assert.deepEqual(acpMcpServers(withToken)[0]?.env.find((entry) => entry.name === 'EXEC_MCP_TOKEN'), {
    name: 'EXEC_MCP_TOKEN',
    value: token,
  });
  // Codex gives MCP servers a filtered environment, so only the name is in its arguments.
  const codexArgs = codexMcpArgs(withToken).join(' ');
  assert.match(codexArgs, /EXEC_MCP_TOKEN/);
  assert.ok(!codexArgs.includes(token));
  assert.equal('EXEC_MCP_TOKEN' in execMcpChildEnvironment(server), false);
});

test('a malformed capability is dropped rather than passed on', () => {
  for (const token of ['', 'has space', 'semi;colon', 'x'.repeat(257), 'new\nline']) {
    const attached = execMcpFromEnv({ EXEC_MCP_COMMAND: STUB }, { token });
    assert.equal(attached?.token, undefined, JSON.stringify(token));
  }
});

test('the child environment carries projectId when provided', () => {
  const serverWithProj = { ...server, projectId: 'proj-123' };
  assert.deepEqual(execMcpChildEnvironment(serverWithProj), {
    EXEC_MCP_SOCKET: SOCKET,
    EXEC_PROJECT_ID: 'proj-123',
    EXEC_MCP_PROJECT_ID: 'proj-123',
  });
  const fromEnv = execMcpFromEnv({ EXEC_MCP_COMMAND: STUB, EXEC_MCP_SOCKET: SOCKET, EXEC_PROJECT_ID: 'proj-abc' });
  assert.equal(fromEnv?.projectId, 'proj-abc');
});

test('the child environment carries workspacePath without overloading projectId', () => {
  const serverWithWs = { ...server, workspacePath: '/path/to/worktree' };
  assert.deepEqual(execMcpChildEnvironment(serverWithWs), {
    EXEC_MCP_SOCKET: SOCKET,
    EXEC_WORKSPACE_PATH: '/path/to/worktree',
    EXEC_MCP_WORKSPACE_PATH: '/path/to/worktree',
  });
  const fromEnv = execMcpFromEnv(
    { EXEC_MCP_COMMAND: STUB, EXEC_MCP_SOCKET: SOCKET },
    { workspacePath: '/path/to/worktree' },
  );
  assert.equal(fromEnv?.workspacePath, '/path/to/worktree');
  assert.equal(fromEnv?.projectId, undefined);
});

test('the child environment carries a stable harness id', () => {
  const serverWithHarness = { ...server, harnessId: 'codex' };
  assert.deepEqual(execMcpChildEnvironment(serverWithHarness), {
    EXEC_MCP_SOCKET: SOCKET,
    EXEC_HARNESS_ID: 'codex',
  });
  const fromEnv = execMcpFromEnv(
    { EXEC_MCP_COMMAND: STUB, EXEC_MCP_SOCKET: SOCKET },
    { harnessId: 'claude_code' },
  );
  assert.equal(fromEnv?.harnessId, 'claude_code');
});

test('steering names the exec server and forbids other browsers', () => {
  const instructions = browserToolDeveloperInstructions(server);
  assert.match(instructions, /## Exec built-in browser/);
  assert.match(instructions, /`exec` MCP server/);
  assert.match(instructions, /Do not use any other browser/);
  assert.match(instructions, /capacity is reached/);
});

test('steering also teaches the interactive views, and canvas sessions do not get it', () => {
  const instructions = browserToolDeveloperInstructions(server);
  assert.match(instructions, /## Interactive views/);
  assert.match(instructions, /```exec-ui/);
  assert.match(instructions, /action="send"/);
  assert.doesNotMatch(browserToolDeveloperInstructions({ ...server, canvasOnly: true }), /Interactive views/);
});

test('the steering preamble is added once, before the user text', () => {
  const preambled = browserPromptPreamble('Inspect the webpage', server, false);
  assert.match(preambled, /^## Exec built-in browser/);
  assert.match(preambled, /Inspect the webpage$/);
  assert.equal(browserPromptPreamble('Inspect the webpage', server, true), 'Inspect the webpage');
  assert.equal(browserPromptPreamble('Inspect the webpage', undefined, false), 'Inspect the webpage');
});

test('voice-request guidance matches Turn 1 prompts where browserPromptPreamble precedes the voice brief', () => {
  const turn1VoicePrompt = browserPromptPreamble('[Voice request. Reply naturally.]\n\nTeach me tides', server, false);
  assert.equal(turn1VoicePrompt.startsWith('[Voice request'), false);
  assert.equal(turn1VoicePrompt.includes('[Voice request.'), true);
  const instructions = browserToolDeveloperInstructions(server);
  assert.doesNotMatch(instructions, /starts with "\[Voice request/);
  assert.match(instructions, /\[Voice request\./);
});
