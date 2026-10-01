import assert from 'node:assert/strict';
import test from 'node:test';

import type { CreateSessionRequest } from '../src/harness-host/adapter.js';
import { AdapterError } from '../src/harness-host/adapter.js';
import { CodexAdapter } from '../src/harness-host/packs/codex/index.js';
import { OpenCodeAdapter } from '../src/harness-host/packs/opencode/index.js';

const REQUEST: CreateSessionRequest = {
  sessionId: 'writer-1', bindingGeneration: 1, threadId: 'memory-lesson:1',
  worktreePath: '/private/exec/memory/writer-runs/1', sessionMode: 'tool_free_output',
};

test('Codex and OpenCode reject private writer mode before any vendor connection', async () => {
  let connections = 0;
  const noConnection = () => { connections += 1; throw new Error('unsafe launch'); };
  const adapters = [
    new CodexAdapter({ emit: () => {}, channelFactory: noConnection }),
    new OpenCodeAdapter({ emit: () => {}, connectionFactory: async () => noConnection() }),
  ];
  for (const adapter of adapters) {
    await assert.rejects(Promise.resolve().then(() => adapter.create(REQUEST)), (error: unknown) =>
      error instanceof AdapterError && error.code === 'unsupported_capability');
  }
  assert.equal(connections, 0);
});
