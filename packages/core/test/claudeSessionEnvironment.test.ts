/** Claude Code must hand the same Exec controls to its child as every other pack. */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { Options, Query } from '@anthropic-ai/claude-agent-sdk';

import type { CreateSessionRequest } from '../src/harness-host/adapter.js';
import { ClaudeCodeAdapter } from '../src/harness-host/packs/claude_code/index.js';

const PLAN_DIR = '/workspace/.exec/plans/EXE-12-add-oauth';

function openWith(extra: Partial<CreateSessionRequest>) {
  let sdkOptions: Options | undefined;
  let spawnedEnv: Record<string, string | undefined> | undefined;
  const adapter = new ClaudeCodeAdapter({
    emit: () => undefined,
    executablePath: '/usr/local/bin/claude',
    spawnFn: ((_command: string, _args: string[], options: { env: Record<string, string> }) => {
      spawnedEnv = options.env;
      return {} as never;
    }) as never,
    queryFactory: ({ options }) => {
      sdkOptions = options;
      return {
        initializationResult: async () => ({ commands: [], models: [] }),
        async *[Symbol.asyncIterator]() {
          yield { type: 'system', subtype: 'init', session_id: 'native-1', model: 'm' };
          await new Promise(() => undefined);
        },
        close: () => undefined,
        interrupt: async () => undefined,
      } as unknown as Query;
    },
    detectFn: async () => ({
      installed: true,
      executablePath: '/usr/local/bin/claude',
      version: '2.1.220',
      configPath: '/home/example/.claude/settings.json',
      configPresent: true,
    }),
  });
  return {
    async create() {
      const ready = await adapter.create({
        bindingGeneration: 1,
        sessionId: 'conversation-1',
        threadId: 'thread-1',
        worktreePath: '/workspace',
        ...extra,
      });
      sdkOptions?.spawnClaudeCodeProcess?.({
        command: 'claude',
        args: [],
        cwd: '/workspace',
        env: {},
        signal: new AbortController().signal,
      });
      await adapter.close(ready.session);
      return { sdkOptions, spawnedEnv };
    },
  };
}

test('Claude Code child receives the plan folder without any delegation', async () => {
  const { sdkOptions, spawnedEnv } = await openWith({
    planningEnvironment: { directory: PLAN_DIR },
  }).create();
  assert.equal(spawnedEnv?.EXEC_PLANNING_DIR, PLAN_DIR);
  assert.equal(sdkOptions?.env?.EXEC_PLANNING_DIR, PLAN_DIR);
  assert.equal(spawnedEnv?.EXEC_DELEGATION_CAP, undefined);
});

test('Claude Code child receives the delegation controls and the plan folder', async () => {
  const { spawnedEnv } = await openWith({
    delegationEnvironment: {
      capability: 'cap-1',
      daemonEndpoint: '/tmp/execd.sock',
      runDir: '/workspace/.exec/runs/run-1/workers/worker-1',
      runId: 'run-1',
      workerId: 'worker-1',
      generation: 1,
    },
    planningEnvironment: { directory: PLAN_DIR },
  }).create();
  assert.equal(spawnedEnv?.EXEC_DELEGATION_CAP, 'cap-1');
  assert.equal(spawnedEnv?.EXEC_DAEMON_ENDPOINT, '/tmp/execd.sock');
  assert.equal(spawnedEnv?.EXEC_RUN_ID, 'run-1');
  assert.equal(spawnedEnv?.EXEC_PLANNING_DIR, PLAN_DIR);
});

test('Claude Code child gets no Exec controls when none were issued', async () => {
  const { spawnedEnv } = await openWith({}).create();
  assert.equal(spawnedEnv?.EXEC_PLANNING_DIR, undefined);
  assert.equal(spawnedEnv?.EXEC_DELEGATION_CAP, undefined);
});
