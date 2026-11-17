import assert from 'node:assert/strict';
import test from 'node:test';
import type * as acp from '@agentclientprotocol/sdk';
import type { CreateSessionRequest, HarnessAdapter } from '../src/harness-host/adapter.js';
import { AntigravityCliAdapter } from '../src/harness-host/packs/antigravity_cli/index.js';
import { CopilotAdapter } from '../src/harness-host/packs/copilot/index.js';
import { CursorAdapter } from '../src/harness-host/packs/cursor/index.js';
import { GrokBuildAdapter } from '../src/harness-host/packs/grok_build/index.js';
import { HermesAdapter } from '../src/harness-host/packs/hermes/index.js';
import { KimiCodeAdapter } from '../src/harness-host/packs/kimi_code/index.js';
import { OmpAdapter } from '../src/harness-host/packs/omp/index.js';
import { MuseCodeAdapter } from '../src/harness-host/packs/muse_code/index.js';

const SESSION = 'b94b18a2-4e10-4c23-a2ab-a5e7ed0eea23';
const CAPABILITY = 'OwnedCanvasRequestCapability';
const ENV = {
  EXEC_MCP_COMMAND: '/tmp/exec-owned-canvas-stub',
  EXEC_MCP_SOCKET: '/tmp/exec-owned-canvas.sock',
  EXEC_MCP_TOKEN: 'AmbientCapabilityMustNotBeUsed',
};

const ACP_CANVAS_KINDS = [
  'copilot',
  'grok_build',
  'kimi_code',
  'antigravity_cli',
  'cursor',
  'muse_code',
  'hermes',
  'omp',
] as const;

type AcpCanvasKind = (typeof ACP_CANVAS_KINDS)[number];

function setup(kind: AcpCanvasKind) {
  const sessions: acp.NewSessionRequest[] = [];
  const prompts: acp.PromptRequest[] = [];
  let opens = 0;
  let closes = 0;
  const options = {
    emit: () => undefined,
    connectionFactory: async () => {
      opens++;
      return {
        client: {
          newSession: async (request: acp.NewSessionRequest) => {
            sessions.push(request);
            return { sessionId: 'owned-native-session', configOptions: [] };
          },
          resumeSession: async () => ({ configOptions: [] }),
          prompt: async (request: acp.PromptRequest) => {
            prompts.push(request);
            return { stopReason: 'end_turn' as const };
          },
          setConfigOption: async () => ({ configOptions: [] }),
          cancel: async () => undefined,
          close: () => undefined,
        },
        close: async () => { closes++; },
      };
    },
  };
  const factories: Record<AcpCanvasKind, () => HarnessAdapter> = {
    copilot: () => new CopilotAdapter(options),
    grok_build: () => new GrokBuildAdapter(options),
    kimi_code: () => new KimiCodeAdapter(options),
    antigravity_cli: () => new AntigravityCliAdapter(options),
    cursor: () => new CursorAdapter(options),
    muse_code: () => new MuseCodeAdapter(options),
    hermes: () => new HermesAdapter(options),
    omp: () => new OmpAdapter(options),
  };
  return { adapter: factories[kind](), sessions, prompts, opens: () => opens, closes: () => closes };
}

async function withEnvironment(action: () => Promise<void>) {
  const old = Object.fromEntries(Object.keys(ENV).map(key => [key, process.env[key]]));
  Object.assign(process.env, ENV);
  try { await action(); } finally {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

function request(extra: Partial<CreateSessionRequest> = {}): CreateSessionRequest {
  return { bindingGeneration: 1, sessionId: SESSION, threadId: 'owned-thread', worktreePath: '/tmp/owned-worktree',
    sessionMode: 'canvas_scoped', mcpToken: CAPABILITY, ...extra };
}

for (const kind of ACP_CANVAS_KINDS) {
  test(`${kind} supplies exact Canvas capability and scoped instructions through its actual adapter`, async () => {
    await withEnvironment(async () => {
      const h = setup(kind);
      const ready = await h.adapter.create(request());
      try {
        assert.equal(h.opens(), 1);
        const servers = h.sessions[0]?.mcpServers;
        assert.equal(servers?.length, 1);
        const server = servers?.[0];
        assert.ok(server && 'command' in server);
        assert.equal(server.name, `exec-canvas-${SESSION}`);
        assert.deepEqual(server.args, ['--canvas-only']);
        const environment = Object.fromEntries(server.env.map(item => [item.name, item.value]));
        assert.equal(environment.EXEC_MCP_TOKEN, CAPABILITY);
        assert.equal(environment.EXEC_HARNESS_ID, kind);
        assert.equal(environment.EXEC_WORKSPACE_PATH, '/tmp/owned-worktree');
        assert.equal(environment.EXEC_MCP_SOCKET, ENV.EXEC_MCP_SOCKET);
        process.env.EXEC_MCP_COMMAND = '/tmp/changed-ambient-stub';
        process.env.EXEC_MCP_TOKEN = 'ChangedAmbientCapability';
        await h.adapter.send(ready.session, 'Draw two frames');
        const text = h.prompts[0]?.prompt[0];
        assert.ok(text && text.type === 'text');
        assert.ok(text.text.includes(`exec-canvas-${SESSION}`));
        assert.ok(text.text.includes('canvas_create_frame'));
        assert.ok(text.text.endsWith('Draw two frames'));
        assert.ok(!text.text.includes('browser_'));
        assert.ok(!text.text.includes(CAPABILITY));
        assert.ok(!text.text.includes('ChangedAmbientCapability'));
      } finally { await h.adapter.close(ready.session); }
      assert.equal(h.closes(), 1);
    });
  });

  test(`${kind} refuses malformed Canvas capability before vendor startup`, async () => {
    await withEnvironment(async () => {
      for (const token of [undefined, '', 'not valid', 'x'.repeat(257)]) {
        const h = setup(kind);
        await assert.rejects(h.adapter.create(request({ mcpToken: token })),
          { code: 'invalid_request' });
        assert.equal(h.opens(), 0);
        assert.equal(h.closes(), 0);
      }
      delete process.env.EXEC_MCP_COMMAND;
      const h = setup(kind);
      await assert.rejects(h.adapter.create(request()), { code: 'unsupported_capability' });
      assert.equal(h.opens(), 0);
    });
  });

  test(`${kind} keeps ordinary ACP descriptors and unknown-session close compatibility`, async () => {
    await withEnvironment(async () => {
      const h = setup(kind);
      const ready = await h.adapter.create(request({ sessionMode: undefined, sessionId: 'ordinary-chat' }));
      try {
        const server = h.sessions[0]?.mcpServers[0];
        assert.ok(server && 'command' in server);
        assert.equal(server.name, kind === 'copilot' || kind === 'antigravity_cli'
          ? 'exec_f7209bccee587901e1f2247a' : 'exec');
        assert.deepEqual(server.args, []);
      } finally { await h.adapter.close(ready.session); }
      await h.adapter.close(ready.session);
      assert.equal(h.closes(), 1);
    });
  });

  for (const replacementCanvas of [true, false]) {
    test(`${kind} stale Canvas close preserves its ${replacementCanvas ? 'Canvas' : 'ordinary'} replacement`, async () => {
      await withEnvironment(async () => {
        const h = setup(kind);
        const old = await h.adapter.create(request());
        await h.adapter.close(old.session);
        const next = await h.adapter.create(request(replacementCanvas ? {} : {
          sessionMode: undefined, mcpToken: undefined,
        }));
        try {
          await h.adapter.close(old.session);
          assert.equal(h.closes(), 1);
          await h.adapter.send(next.session, 'Make the title larger.');
          assert.equal(h.prompts.length, 1);
        } finally { await h.adapter.close(next.session); }
        assert.equal(h.closes(), 2);
      });
    });
  }
}
