/** Exercise the installed SDK's real argv builder and private control framing. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ClaudeCodeAdapter } from '../src/harness-host/packs/claude_code/index.js';

const SECRET = 'synthetic-sdk-private-value';
const TOKEN = 'SyntheticFirstpartyToken';
const CLI_FIXTURE = `
const { createInterface } = require('node:readline');
const { writeFileSync } = require('node:fs');
let servers = {};
const input = createInterface({ input: process.stdin });
input.on('line', (line) => {
  const message = JSON.parse(line);
  if (message.type !== 'control_request') return;
  const request = message.request;
  let result = {};
  if (request.subtype === 'initialize') result = { models: [], commands: [] };
  if (request.subtype === 'mcp_set_servers') {
    servers = request.servers;
    writeFileSync(process.argv[2], JSON.stringify({
      exactEnv: servers.Local?.env?.API_KEY === '${SECRET}',
      exactHeader: servers.Remote?.headers?.Authorization === '${SECRET}',
      builtinAttached: servers.exec?.env?.EXEC_MCP_TOKEN === '${TOKEN}',
      noParentToken: !Object.hasOwn(process.env, 'EXEC_MCP_TOKEN'),
    }));
    result = { added: Object.keys(servers), removed: [], errors: {} };
  }
  if (request.subtype === 'mcp_status') result = {
    mcpServers: Object.keys(servers).map((name) => ({ name, status: 'connected' })),
  };
  process.stdout.write(JSON.stringify({ type: 'control_response', response: {
    subtype: 'success', request_id: message.request_id, response: result,
  } }) + '\\n');
});
`;

for (const custom of [true, false]) for (const operation of ['create', 'resume'] as const) {
  test(`installed Claude SDK ${custom ? 'custom' : 'firstparty'} ${operation} keeps secrets out of argv and attaches them privately`, { timeout: 5000 }, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'exec-claude-custom-sdk-'));
    const script = join(directory, 'fixture.cjs');
    const marker = join(directory, 'control-observed.json');
    await writeFile(script, CLI_FIXTURE);
    const launches: string[][] = [];
    const parentHasToken: boolean[] = [];
    const previous = process.env.EXEC_MCP_COMMAND;
    process.env.EXEC_MCP_COMMAND = process.execPath;
    const adapter = new ClaudeCodeAdapter({ emit: () => undefined, executablePath: process.execPath,
      spawnFn: (_command, args, options) => {
        launches.push([...args]);
        parentHasToken.push(Object.hasOwn(options.env ?? {}, 'EXEC_MCP_TOKEN'));
        return spawn(process.execPath, [script, marker], options);
      } });
    const request = { sessionId: 'chat', mcpToken: TOKEN, bindingGeneration: 1, threadId: 'thread', worktreePath: directory,
      ...(custom ? { customMcpConfig: JSON.stringify([
        { name: 'Local', type: 'stdio', command: '/usr/bin/fixture', args: [], env: { API_KEY: SECRET } },
        { name: 'Remote', type: 'http', url: 'https://example.com/mcp', headers: { Authorization: SECRET } },
      ]) } : {}) };
    try {
      const ready = operation === 'create' ? await adapter.create(request)
        : await adapter.resume({ ...request, nativeSessionId: '00000000-0000-4000-8000-000000000001' });
      try {
        assert.equal(launches.length, 1);
        assert.ok(!JSON.stringify(launches).includes(SECRET), 'actual SDK argv must contain no credentials');
        assert.ok(!JSON.stringify(launches).includes(TOKEN), 'first-party capability also stays off argv');
        assert.deepEqual(parentHasToken, [false], 'parent Claude process environment must not contain its MCP capability');
        assert.deepEqual(JSON.parse(await readFile(marker, 'utf8')),
          { exactEnv: custom, exactHeader: custom, builtinAttached: true, noParentToken: true });
      } finally { await adapter.close(ready.session); }
    } finally {
      if (previous === undefined) delete process.env.EXEC_MCP_COMMAND;
      else process.env.EXEC_MCP_COMMAND = previous;
      await rm(directory, { recursive: true, force: true });
    }
  });
}
