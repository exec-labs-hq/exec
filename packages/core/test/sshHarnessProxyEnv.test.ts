import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import type { Options, Query } from '@anthropic-ai/claude-agent-sdk';

import { ClaudeCodeAdapter, validateClaudeBaseUrl } from '../src/harness-host/packs/claude_code/index.js';
import { OpenCodeAdapter, openCodeV1Environment, openCodeV2Environment } from '../src/harness-host/packs/opencode/index.js';
import { PACK_REGISTRATIONS, loadPacks, readLaunchOptions } from '../src/harness-host/registry.js';
import { ChildProcessChannel, childProcessEnvironment, type SpawnFn } from '../src/harness-host/transport/childProcessChannel.js';

async function withProcessEnv<T>(
  overrides: Readonly<Record<string, string | undefined>>,
  run: () => Promise<T> | T,
): Promise<T> {
  const keys = Object.keys(overrides);
  const previous = keys.map((key) => [key, process.env[key]] as const);
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function fakeChild() {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; kill: () => boolean; pid: number;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  child.pid = 101;
  return child;
}

async function openClaudeSession(options: { apiKey?: string; baseUrl?: string }) {
  let sdkOptions: Options | undefined;
  let spawnedEnv: Record<string, string | undefined> | undefined;
  const adapter = new ClaudeCodeAdapter({
    emit: () => undefined,
    executablePath: '/usr/local/bin/claude',
    ...options,
    spawnFn: ((_cmd, _args, spawnOpts) => {
      spawnedEnv = spawnOpts.env as Record<string, string | undefined>;
      return fakeChild() as never;
    }) as SpawnFn,
    queryFactory: ({ options: received }) => {
      sdkOptions = received;
      return {
        initializationResult: async () => ({ commands: [], models: [] }),
        async *[Symbol.asyncIterator]() {
          yield { type: 'system', subtype: 'init', session_id: 'native-ssh-1', model: 'claude' };
          await new Promise(() => undefined);
        },
        close: () => undefined,
        interrupt: async () => undefined,
      } as unknown as Query;
    },
    detectFn: async () => ({
      installed: true, executablePath: '/usr/local/bin/claude', version: '2.1.220',
      configPath: '/tmp/.claude/settings.json', configPresent: true,
    }),
  });
  const ready = await adapter.create({
    bindingGeneration: 1, sessionId: 'claude-ssh-1', threadId: 'thread-ssh-1', worktreePath: '/workspace',
  });
  sdkOptions?.spawnClaudeCodeProcess?.({
    command: 'claude', args: [], cwd: '/workspace', signal: new AbortController().signal,
    env: { ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY },
  });
  await adapter.close(ready.session);
  return { sdkOptions, spawnedEnv };
}

test('Claude Code wires EXEC_HARNESS_CLAUDE_BASE_URL and strips ambient ANTHROPIC_*', async () => {
  await withProcessEnv(
    {
      ANTHROPIC_API_KEY: 'ambient-claude-secret',
      ANTHROPIC_BASE_URL: 'https://evil-ambient.example.test',
      EXEC_HARNESS_CLAUDE_API_KEY: 'scoped-proxy-token',
      EXEC_HARNESS_CLAUDE_BASE_URL: 'http://127.0.0.1:18421/anthropic',
      EXEC_HARNESS_EXECUTABLES_JSON: undefined,
    },
    async () => {
      const launch = readLaunchOptions();
      assert.equal(launch.claudeApiKey, 'scoped-proxy-token');
      assert.equal(launch.claudeBaseUrl, 'http://127.0.0.1:18421/anthropic');
      const { adapters } = loadPacks(() => undefined, PACK_REGISTRATIONS, 'claude_code', launch);
      assert.equal(adapters.length, 1);

      const { sdkOptions, spawnedEnv } = await openClaudeSession({
        apiKey: launch.claudeApiKey,
        baseUrl: launch.claudeBaseUrl,
      });
      assert.equal(sdkOptions?.env?.ANTHROPIC_API_KEY, 'scoped-proxy-token');
      assert.equal(sdkOptions?.env?.ANTHROPIC_BASE_URL, 'http://127.0.0.1:18421/anthropic');
      assert.equal(spawnedEnv?.ANTHROPIC_API_KEY, 'scoped-proxy-token');
      assert.equal(spawnedEnv?.ANTHROPIC_BASE_URL, 'http://127.0.0.1:18421/anthropic');
    },
  );

  await withProcessEnv(
    {
      ANTHROPIC_API_KEY: 'ambient-claude-secret',
      ANTHROPIC_BASE_URL: 'https://evil-ambient.example.test',
      EXEC_HARNESS_CLAUDE_API_KEY: undefined,
      EXEC_HARNESS_CLAUDE_BASE_URL: undefined,
    },
    async () => {
      const launch = readLaunchOptions();
      assert.equal(launch.claudeApiKey, undefined);
      assert.equal(launch.claudeBaseUrl, undefined);
      const { sdkOptions, spawnedEnv } = await openClaudeSession({});
      assert.equal(sdkOptions?.env?.ANTHROPIC_API_KEY, undefined);
      assert.equal(sdkOptions?.env?.ANTHROPIC_BASE_URL, undefined);
      assert.equal(spawnedEnv?.ANTHROPIC_API_KEY, undefined);
      assert.equal(spawnedEnv?.ANTHROPIC_BASE_URL, undefined);
    },
  );

  const invalidUrls = [
    '', 'ftp://127.0.0.1:8080', 'file:///etc/passwd', 'http://127.0.0.1:8080 /v1',
    'http://127.0.0.1:8080\r\nX-Injected: 1', 'http://user:secret@127.0.0.1:8080', 'https://proxy.example.test/v1#frag',
  ];
  for (const invalid of invalidUrls) {
    assert.equal(validateClaudeBaseUrl(invalid), undefined, `expected ${JSON.stringify(invalid)} to be rejected`);
    const { sdkOptions } = await openClaudeSession({ baseUrl: invalid });
    assert.equal(sdkOptions?.env?.ANTHROPIC_BASE_URL, undefined);
  }
});

test('Codex and Pi receive EXEC_HARNESS_OPENAI_* while raw OPENAI_* stays stripped', async () => {
  await withProcessEnv(
    {
      OPENAI_API_KEY: 'ambient-openai-secret',
      OPENAI_BASE_URL: 'https://ambient.example.test/v1',
      EXEC_HARNESS_OPENAI_API_KEY: 'scoped-openai-token',
      EXEC_HARNESS_OPENAI_BASE_URL: 'http://127.0.0.1:19420/v1',
    },
    () => {
      for (const tag of ['codex', 'pi'] as const) {
        let captured: Record<string, string | undefined> | undefined;
        const channel = new ChildProcessChannel({
          command: tag, cwd: '/tmp', logTag: tag,
          spawnFn: ((_cmd, _args, opts) => {
            captured = opts.env as Record<string, string | undefined>;
            return fakeChild() as never;
          }) as SpawnFn,
        });
        assert.equal(captured?.OPENAI_API_KEY, 'scoped-openai-token');
        assert.equal(captured?.OPENAI_BASE_URL, 'http://127.0.0.1:19420/v1');
        void channel;
      }
      for (const unrelated of ['pi-exec-mcp', 'acp-mcp', 'fixture']) {
        const env = childProcessEnvironment(unrelated);
        assert.equal(env.OPENAI_API_KEY, undefined);
        assert.equal(env.OPENAI_BASE_URL, undefined);
      }
    },
  );

  const stripped = childProcessEnvironment('codex', undefined, {
    PATH: '/usr/bin',
    OPENAI_API_KEY: 'ambient-openai-secret',
    OPENAI_BASE_URL: 'https://ambient.example.test/v1',
    EXEC_HARNESS_OPENAI_API_KEY: 'bad\nkey',
    EXEC_HARNESS_OPENAI_BASE_URL: 'ws://127.0.0.1:9000',
  });
  assert.equal(stripped.OPENAI_API_KEY, undefined);
  assert.equal(stripped.OPENAI_BASE_URL, undefined);
});

test('OpenCode V1 server spawn forwards config and XDG roots matching V2 without leaking secrets', async () => {
  const source = {
    OPENCODE_CONFIG: '/sandbox/opencode.json',
    OPENCODE_CONFIG_DIR: '/sandbox/opencode-dir',
    OPENCODE_CONFIG_CONTENT: '{"model":"openai/gpt-5"}',
    XDG_DATA_HOME: '/sandbox/xdg/data',
    XDG_CACHE_HOME: '/sandbox/xdg/cache',
    XDG_STATE_HOME: '/sandbox/xdg/state',
    OPENAI_API_KEY: 'ambient-openai-secret',
    ANTHROPIC_BASE_URL: 'https://ambient.example.test',
  };
  assert.deepEqual(openCodeV1Environment(source), openCodeV2Environment(source));

  await withProcessEnv(source, async () => {
    let spawnedEnv: Record<string, string | undefined> | undefined;
    const adapter = new OpenCodeAdapter({
      emit: () => undefined,
      spawnFn: ((_cmd, _args, opts) => {
        spawnedEnv = opts.env as Record<string, string | undefined>;
        throw new Error('stop after recording V1 server spawn');
      }) as SpawnFn,
    });
    await assert.rejects(adapter.create({
      bindingGeneration: 1, sessionId: 'opencode-v1-ssh', threadId: 'thread-opencode-ssh', worktreePath: '/tmp',
    }));
    assert.equal(spawnedEnv?.OPENCODE_CONFIG, '/sandbox/opencode.json');
    assert.equal(spawnedEnv?.OPENCODE_CONFIG_DIR, '/sandbox/opencode-dir');
    assert.equal(spawnedEnv?.OPENCODE_CONFIG_CONTENT, '{"model":"openai/gpt-5"}');
    assert.equal(spawnedEnv?.XDG_DATA_HOME, '/sandbox/xdg/data');
    assert.equal(spawnedEnv?.XDG_CACHE_HOME, '/sandbox/xdg/cache');
    assert.equal(spawnedEnv?.XDG_STATE_HOME, '/sandbox/xdg/state');
    assert.equal(spawnedEnv?.OPENAI_API_KEY, undefined);
    assert.equal(spawnedEnv?.ANTHROPIC_BASE_URL, undefined);
  });
});
