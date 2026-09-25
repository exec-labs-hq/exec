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
      EXEC_BROWSER_MCP_URL: 'http://127.0.0.1:7777/mcp',
      EXEC_BROWSER_MCP_TOKEN: 'browser-secret-token',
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
  assert.equal(capturedEnv.EXEC_BROWSER_MCP_URL, 'http://127.0.0.1:7777/mcp');
  assert.equal(capturedEnv.EXEC_BROWSER_MCP_TOKEN, 'browser-secret-token');
  assert.ok(capturedEnv.PATH);
});
