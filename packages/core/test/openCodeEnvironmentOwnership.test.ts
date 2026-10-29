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

test('ordinary OpenCode gives its Exec capability to the Exec child only, never an unrelated one', { timeout: 15_000 }, async () => {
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
      // The unrelated child stands for any saved third-party server OpenCode starts.
      const unrelated = await fixture.read('unrelated.json') as { token: string | null; config: string | null };
      assert.equal(unrelated.token, null);
      assert.deepEqual(JSON.parse(unrelated.config ?? '{}'), { unrelated: 'retained ordinary config' });
      assert.ok(!(unrelated.config ?? '').includes('SyntheticOrdinaryGrant'));
      assert.deepEqual(await fixture.read('scoped.json'),
        { token: 'SyntheticOrdinaryGrant', config: JSON.stringify({ unrelated: 'retained ordinary config' }) });
      const attachment = await fixture.read('attachment.json') as { name: string };
      assert.equal(attachment.name, 'exec');
      assert.equal(fixture.children.length, 1);
      assert.ok(!fixture.children[0].child.spawnargs.join('\n').includes('SyntheticOrdinaryGrant'));
    } finally {
      if (ready) await adapter.close(ready.session);
      await fixture.cleanup();
    }
  });
});
