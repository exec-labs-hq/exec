import assert from 'node:assert/strict';
import test from 'node:test';

import { AdapterError, type CreateSessionRequest } from '../src/harness-host/adapter.js';
import { AntigravityCliAdapter } from '../src/harness-host/packs/antigravity_cli/index.js';
import { CommandCodeAdapter } from '../src/harness-host/packs/command_code/index.js';
import type { BatchProcessRequest } from '../src/harness-host/transport/batch.js';

/*
 * Command Code and Antigravity CLI carry the Canvas capability in the child environment
 * (see canvasBatchHarnesses.test.ts). Without the Exec stub there is nothing to scope, so a
 * Canvas session must still fail honestly before any process instead of becoming an ordinary
 * tool-less chat.
 */

const TOKEN = 'canvas-token-synthetic-0123456789abcdefghijklmnopqrstuvwxyz';

function request(harnessId: string, sessionMode?: 'canvas_scoped'): CreateSessionRequest {
  return {
    sessionId: '11111111-1111-4111-8111-111111111111',
    bindingGeneration: 1,
    threadId: 'thread',
    worktreePath: '/tmp/canvas-worktree',
    ...(sessionMode ? { sessionMode, mcpToken: TOKEN } : {}),
    harnessId,
  } as CreateSessionRequest;
}

const cases = [
  ['command_code', (runs: BatchProcessRequest[]) => new CommandCodeAdapter({
    emit: () => undefined,
    detectFn: async () => ({ installed: true, version: '1.80.0' }),
    runBatch: async (batch) => { runs.push(batch); throw new Error('no process may start'); },
  })],
  ['antigravity_cli', (runs: BatchProcessRequest[]) => new AntigravityCliAdapter({
    emit: () => undefined,
    detectFn: async () => ({ installed: true, version: '1.3.2', settingsPath: '/tmp/settings.json', settingsPresent: true }),
    runBatch: async (batch) => { runs.push(batch); throw new Error('no process may start'); },
  })],
] as const;

for (const [harnessId, build] of cases) {
  test(`${harnessId} refuses a Canvas session without the Exec stub before any process starts, without echoing the capability`, async () => {
    const runs: BatchProcessRequest[] = [];
    const adapter = build(runs);
    await assert.rejects(
      adapter.create(request(harnessId, 'canvas_scoped')),
      (error: unknown) => {
        assert.ok(error instanceof AdapterError);
        assert.equal(error.code, 'unsupported_capability');
        assert.match(error.message, /Canvas/);
        assert.ok(!error.message.includes(TOKEN));
        return true;
      },
    );
    assert.deepEqual(runs, []);
  });

  test(`control: ${harnessId} ordinary create is unchanged`, async () => {
    const runs: BatchProcessRequest[] = [];
    const adapter = build(runs);
    try {
      await adapter.create(request(harnessId));
    } catch { /* the legacy cleanup may call the fake runner; only the refusal matters */ }
    // An ordinary create is never refused for Canvas reasons.
    const ready = await adapter.create({ ...request(harnessId), sessionId: '22222222-2222-4222-8222-222222222222' })
      .catch((error: unknown) => error);
    assert.ok(!(ready instanceof AdapterError) || !/Canvas/.test(ready.message));
  });
}
