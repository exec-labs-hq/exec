import assert from 'node:assert/strict';
import test from 'node:test';
import { OpenCodeAdapter } from '../src/harness-host/packs/opencode/index.js';
import { environmentFixture } from './openCodeEnvironmentFixture.js';
import { name, request, token, withStub } from './openCodeCanvasFixture.js';

// These use an owned Node launch recorder, not an installed vendor or paid turn.
test('Canvas capability reaches its attached MCP child and no unrelated child', { timeout: 15_000 }, async () => {
  await withStub(async () => {
    const fixture = await environmentFixture();
    const adapter = new OpenCodeAdapter({
      emit: () => {}, executablePath: process.execPath, spawnFn: fixture.spawnFn,
    });
    let ready: Awaited<ReturnType<OpenCodeAdapter['create']>> | undefined;
    try {
      ready = await adapter.create({ ...request, worktreePath: fixture.directory });
      assert.deepEqual(await fixture.read('unrelated.json'), { token: null, config: null });
      assert.deepEqual(await fixture.read('scoped.json'), { token, config: null });
      const attachment = await fixture.read('attachment.json') as {
        name: string; config: { command: string[]; environment: Record<string, string> };
      };
      assert.equal(attachment.name, name);
      assert.deepEqual(attachment.config.command, ['/tmp/exec-mcp-fixture', '--canvas-only']);
      assert.equal(attachment.config.environment.EXEC_MCP_TOKEN, token);
      assert.equal(fixture.children.length, 1);
      assert.ok(!fixture.children[0].child.spawnargs.join('\n').includes(token));
      assert.equal(ready.session.nativeSessionId, 'owned-native-session');
    } finally {
      if (ready) await adapter.close(ready.session);
      await fixture.cleanup();
    }
  });
});

test('ordinary OpenCode retains its existing MCP environment and inline configuration', { timeout: 15_000 }, async () => {
  await withStub(async () => {
    const fixture = await environmentFixture();
    const adapter = new OpenCodeAdapter({
      emit: () => {}, executablePath: process.execPath, spawnFn: fixture.spawnFn,
    });
    let ready: Awaited<ReturnType<OpenCodeAdapter['create']>> | undefined;
    try {
      ready = await adapter.create({
        ...request, sessionMode: undefined, mcpToken: 'SyntheticOrdinaryGrant', worktreePath: fixture.directory,
      });
      const child = await fixture.read('unrelated.json') as { token: string; config: string };
      assert.equal(child.token, 'SyntheticOrdinaryGrant');
      const config = JSON.parse(child.config);
      assert.equal(config.unrelated, 'retained ordinary config');
      assert.equal(config.mcp.servers.exec.environment.EXEC_MCP_TOKEN, child.token);
      assert.equal(fixture.children.length, 1);
    } finally {
      if (ready) await adapter.close(ready.session);
      await fixture.cleanup();
    }
  });
});
