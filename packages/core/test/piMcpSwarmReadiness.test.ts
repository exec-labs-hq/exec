import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import type { PiMcpClient } from '../src/harness-host/packs/pi/mcp/client.js';
import { PiMcpLaunch } from '../src/harness-host/packs/pi/mcp/launch.js';

/** A swarm grant intentionally has no Loop tools. Admission must use its own tools. */
function fixture(initial: string[], canvasOnly?: true, connectError?: Error) {
  let names = initial;
  const launch = new PiMcpLaunch({
    request: {
      sessionId: 'swarm-worker', bindingGeneration: 1, threadId: 'thread',
      worktreePath: '/project', filePolicy: 'read_only',
    },
    server: { command: '/exec/bin/exec-mcp', token: 'worker_capability', ...(canvasOnly ? { canvasOnly } : {}) },
    resumeSessionFile: null,
    clientFactory: () => ({
      connect: async () => { if (connectError) throw connectError; },
      close: async () => {},
      listTools: () => names.map((name) => ({ name, inputSchema: { type: 'object' } })),
    }) as unknown as PiMcpClient,
  });
  return { launch, replaceTools: (tools: string[]) => { names = tools; } };
}

test('a scoped read-only Pi swarm worker admits its own reporting tools without Loop tools', () => {
  const { launch } = fixture(['orchestration_status', 'orchestration_send', 'orchestration_wait']);
  assert.doesNotThrow(() => launch.assertRequiredTools());
});

test('scoped Pi startup preserves a known failure and conceals arbitrary provider details', async () => {
  for (const reason of [
    'The Exec tool catalog is invalid.',
    'The Exec tool catalog is too large.',
  ]) {
    const { launch } = fixture([], undefined, new Error(reason));
    await assert.rejects(launch.start(), (error: unknown) => error instanceof Error && error.message === reason);
    await launch.close();
  }
  const { launch } = fixture([], undefined, new Error('Provider leaked SECRET at /private/session'));
  await assert.rejects(launch.start(), (error: unknown) => error instanceof Error &&
    error.message === 'Exec tools could not start for this Pi conversation.');
  await launch.close();
});

test('a scoped Pi swarm worker refuses missing, incomplete, and withdrawn reporting tools', () => {
  for (const tools of [[], ['browser_read'], ['orchestration_status'], ['orchestration_send']]) {
    const { launch } = fixture(tools);
    assert.throws(() => launch.assertRequiredTools(), /Exec tools are unavailable/);
  }
  const { launch, replaceTools } = fixture(['orchestration_status', 'orchestration_send']);
  assert.doesNotThrow(() => launch.assertRequiredTools());
  replaceTools(['orchestration_status']);
  assert.throws(() => launch.assertRequiredTools(), /Exec tools are unavailable/);
});

test('swarm support preserves Loop and Canvas admission restrictions', () => {
  assert.doesNotThrow(() => fixture(['loop_status', 'loop_report']).launch.assertRequiredTools());
  assert.doesNotThrow(() => fixture(['canvas_list', 'canvas_screenshot'], true).launch.assertRequiredTools());
  for (const tools of [
    ['orchestration_status', 'orchestration_send'],
    ['canvas_list', 'canvas_screenshot', 'orchestration_send'],
  ]) {
    assert.throws(() => fixture(tools, true).launch.assertRequiredTools(), /Exec tools are unavailable/);
  }
});

test('read-only Pi includes its authorized MCP tools in the vendor tool allowlist', async () => {
  const authorized = ['orchestration_status', 'orchestration_send', 'browser_read'];
  const tools = [...authorized, 'bash', 'edit', 'write'];
  let args: readonly string[] = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: 0, signalCode: null, stdio: [null, null, null, new PassThrough()],
  });
  const launch = new PiMcpLaunch({
    request: {
      sessionId: 'readonly', bindingGeneration: 1, threadId: 'thread',
      worktreePath: '/project', filePolicy: 'read_only',
    },
    server: { command: '/exec/bin/exec-mcp', token: 'worker_capability' },
    resumeSessionFile: null,
    clientFactory: () => ({
      connect: async () => {}, close: async () => {},
      listTools: () => tools.map((name) => ({ name, inputSchema: { type: 'object' } })),
    }) as unknown as PiMcpClient,
    spawnFn: (_program, argv) => {
      args = argv;
      return child as unknown as ChildProcess;
    },
  });
  try {
    await launch.start();
    assert.deepEqual(args.slice(0, 4), ['--mode', 'rpc', '--tools', `read,grep,find,ls,${authorized.join(',')}`]);
    assert.ok(!args[3]!.split(',').some((name) => ['bash', 'edit', 'write'].includes(name)));
  } finally {
    await launch.close();
  }
});
