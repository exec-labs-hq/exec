import assert from 'node:assert/strict';
import test from 'node:test';

import { runBatchProcess, type BatchProcessRequest } from '../src/harness-host/transport/batch.js';

test('runBatchProcess forwards request.env without replacing the allowlisted base', async () => {
  const controller = new AbortController();
  const request: BatchProcessRequest = {
    command: process.execPath,
    args: ['-e', 'process.stdout.write(JSON.stringify(process.env))'],
    cwd: process.cwd(),
    env: {
      EXEC_MCP_SOCKET: '/tmp/exec/mcp.sock',
      EXEC_HARNESS_CLAUDE_API_KEY: 'harness-secret-key',
    },
    signal: controller.signal,
    policy: {
      inactivityTimeoutMs: 5_000,
      hardTimeoutMs: 10_000,
      cancelGraceMs: 1_000,
      reapTimeoutMs: 1_000,
      outputLimitBytes: 64 * 1024,
    },
  };

  const result = await runBatchProcess(request);
  assert.equal(result.terminalState, 'succeeded');
  const capturedEnv = JSON.parse(result.stdout) as Record<string, string>;
  assert.equal(capturedEnv.EXEC_MCP_SOCKET, '/tmp/exec/mcp.sock');
  assert.equal(capturedEnv.EXEC_HARNESS_CLAUDE_API_KEY, 'harness-secret-key');
  assert.ok(capturedEnv.PATH);
});
