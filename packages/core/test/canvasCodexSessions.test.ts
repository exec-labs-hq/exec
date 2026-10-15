import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { CreateSessionRequest } from '../src/harness-host/adapter.js';
import { CodexAdapter } from '../src/harness-host/packs/codex/index.js';
import { ReplayChannel } from './integration/canvasCodexReplay.js';

const SESSION = 'b94b18a2-4e10-4c23-a2ab-a5e7ed0eea23';
const NAME = `exec-canvas-${SESSION}`;
const CAPABILITY = 'OwnedCanvasRequestCapability';
const ENV = { EXEC_MCP_COMMAND: '/tmp/owned-canvas-stub',
  EXEC_MCP_SOCKET: '/tmp/owned-canvas.sock', EXEC_MCP_TOKEN: 'AmbientCapability' };
const captures = ['handshake', 'turn'].map(name => readFileSync(
  join(import.meta.dirname, 'golden/codex', `${name}.ndjson`), 'utf8').trim().split('\n'));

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
  return { sessionId: SESSION, threadId: 'owned-thread', worktreePath: '/tmp/owned-worktree',
    sessionMode: 'canvas_scoped', mcpToken: CAPABILITY, bindingGeneration: 1, ...extra };
}

for (const resume of [false, true]) {
  test(`Codex ${resume ? 'resume' : 'create'} retains Canvas instructions for the first prompt`, async () => {
    await withEnvironment(async () => {
      const channel = new ReplayChannel(captures);
      const adapter = new CodexAdapter({ emit: () => undefined, channelFactory: () => channel });
      const ready = resume
        ? await adapter.resume({ ...request(), nativeSessionId: 'owned-native-session' })
        : await adapter.create(request());
      try {
        const frame = channel.requestsFor(resume ? 'thread/resume' : 'thread/start')[0]!;
        const params = frame.params as Record<string, unknown>;
        assert.match(String(params.developerInstructions), /canvas_list or canvas_open first/);
        assert.ok(String(params.developerInstructions).includes(NAME));
        assert.ok(!String(params.developerInstructions).includes('browser_'));
        assert.ok(!String(params.developerInstructions).includes(CAPABILITY));
        process.env.EXEC_MCP_TOKEN = 'ChangedAmbientCapability';
        await adapter.send(ready.session, 'Make the title larger.');
        const turn = channel.requestsFor('turn/start')[0]!;
        const input = (turn.params as { input: Array<{ text: string }> }).input;
        assert.ok(input[0]!.text.includes(NAME));
        assert.ok(input[0]!.text.includes('Make the title larger.'));
        assert.ok(!input[0]!.text.includes('browser_'));
        assert.ok(!input[0]!.text.includes(CAPABILITY));
        assert.ok(!input[0]!.text.includes('ChangedAmbientCapability'));
      } finally { await adapter.close(ready.session); }
    });
  });
}

test('Codex rejects malformed Canvas capabilities before opening a vendor channel', async () => {
  await withEnvironment(async () => {
    for (const mcpToken of [undefined, '', 'not valid', 'x'.repeat(257)]) {
      let opens = 0;
      const adapter = new CodexAdapter({ emit: () => undefined,
        channelFactory: () => { opens++; return new ReplayChannel(captures); } });
      await assert.rejects(adapter.create(request({ mcpToken })), { code: 'invalid_request' });
      assert.equal(opens, 0);
    }
  });
});

test('ordinary Codex retains its existing browser guidance', async () => {
  await withEnvironment(async () => {
    const channel = new ReplayChannel(captures);
    const adapter = new CodexAdapter({ emit: () => undefined, channelFactory: () => channel });
    const ready = await adapter.create(request({ sessionMode: undefined, mcpToken: undefined }));
    try {
      const params = channel.requestsFor('thread/start')[0]!.params as Record<string, unknown>;
      assert.ok(String(params.developerInstructions).includes('browser_'));
      assert.ok(!String(params.developerInstructions).includes(NAME));
    } finally { await adapter.close(ready.session); }
  });
});

for (const replacementCanvas of [true, false]) {
  test(`Codex stale Canvas close preserves its ${replacementCanvas ? 'Canvas' : 'ordinary'} replacement`, async () => {
    await withEnvironment(async () => {
      const channels: ReplayChannel[] = [];
      const adapter = new CodexAdapter({ emit: () => undefined, channelFactory: () => {
        const channel = new ReplayChannel(captures);
        channels.push(channel);
        return channel;
      } });
      const old = await adapter.create(request());
      await adapter.close(old.session);
      const next = await adapter.create(request(replacementCanvas ? {} : {
        sessionMode: undefined, mcpToken: undefined,
      }));
      try {
        await adapter.close(old.session);
        await adapter.send(next.session, 'Make the title larger.');
        assert.equal(channels[1]!.requestsFor('turn/start').length, 1);
      } finally { await adapter.close(next.session); }
    });
  });
}
