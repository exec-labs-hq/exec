import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable, Writable } from 'node:stream';
import test from 'node:test';

import { AcpChildProcess, AcpClient } from '../src/harness-host/transport/acp.js';

test('AcpChildProcess.stream works before loadAcpSdk() and memoizes repeated reads', async () => {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: () => boolean;
    pid: number;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  child.pid = 77;

  const proc = new AcpChildProcess({
    command: 'fixture-acp-agent',
    args: [],
    cwd: '/tmp',
    logTag: 'fixture',
    log: () => {},
    spawnFn: () => child as never,
  });

  // Accessed synchronously BEFORE loadAcpSdk() has ever been called in this process!
  const firstStream = proc.stream;
  const secondStream = proc.stream;
  assert.equal(firstStream, secondStream, 'repeated proc.stream reads return the same stream');

  // Wire a minimal ACP peer onto the other side of child.stdin / child.stdout after SDK loads.
  const sdk = await import('@agentclientprotocol/sdk');
  const agentStream = sdk.ndJsonStream(
    Writable.toWeb(child.stdout) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdin) as ReadableStream<Uint8Array>,
  );
  sdk
    .agent({ name: 'cold-start fixture agent' })
    .onRequest(sdk.methods.agent.initialize, ({ params }) => ({
      protocolVersion: params.protocolVersion,
      agentCapabilities: {},
    }))
    .onRequest(sdk.methods.agent.session.new, () => ({ sessionId: 'cold-session-1' }))
    .connect(agentStream);

  const client = await AcpClient.connect({
    stream: firstStream,
    onSessionUpdate: () => {},
    onPermissionRequest: async () => ({ outcome: { outcome: 'cancelled' } }),
  });
  const created = await client.newSession({ cwd: '/tmp/worktree', mcpServers: [] });
  assert.equal(created.sessionId, 'cold-session-1');

  client.close();
  child.emit('exit', 0, null);
});
