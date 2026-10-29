import assert from 'node:assert/strict';
import test from 'node:test';
import type { SpawnFn } from '../src/harness-host/transport/childProcessChannel.js';
import { OpenCodeAdapter } from '../src/harness-host/packs/opencode/index.js';
import { adapterFixture, name, request, token, withStub } from './openCodeCanvasFixture.js';

test('Canvas OpenCode parent contains no grant or inline config even with ambient configured tools', async () => {
  await withStub(async () => {
    const launches: Array<Record<string, string | undefined>> = [];
    const spawnFn: SpawnFn = (_command, _args, options) => {
      launches.push(options.env ?? {});
      throw new Error('Owned recorder stops after the real adapter launch boundary');
    };
    const adapter = new OpenCodeAdapter({ emit: () => {}, spawnFn });
    await assert.rejects(adapter.create(request));
    assert.equal(launches.length, 1);
    assert.equal(launches[0].EXEC_MCP_TOKEN, undefined);
    assert.equal(launches[0].OPENCODE_CONFIG_CONTENT, undefined);
    assert.ok(!JSON.stringify(launches).includes(token));
  });
});

test('Canvas attaches its exact retained target and grant before creating any OpenCode session', async () => {
  await withStub(async () => {
    const f = adapterFixture(async () => {});
    const ready = await f.adapter.create(request);
    try {
      assert.deepEqual(f.operations, ['attach', 'create']);
      assert.deepEqual(f.attached, [{ name, config: {
        type: 'local', command: ['/tmp/exec-mcp-fixture', '--canvas-only'],
        environment: {
          EXEC_MCP_SOCKET: '/tmp/exec-mcp-fixture.sock',
          EXEC_WORKSPACE_PATH: '/tmp/exec-canvas-fixture',
          EXEC_MCP_WORKSPACE_PATH: '/tmp/exec-canvas-fixture',
          EXEC_HARNESS_ID: 'opencode', EXEC_MCP_TOKEN: token,
        }, cwd: '/tmp/exec-canvas-fixture',
      } }]);
      process.env.EXEC_MCP_COMMAND = '/tmp/unrelated-changed-command';
      process.env.EXEC_MCP_TOKEN = 'SyntheticChangedGrant';
      f.adapter.bound(ready.session);
      await f.adapter.send(ready.session, 'exact task text');
      assert.ok(f.prompts[0].parts[0].text.includes(name));
      assert.ok(f.prompts[0].parts[0].text.endsWith('exact task text'));
      assert.ok(!f.prompts[0].parts[0].text.includes('Exec built-in browser'));
      assert.ok(!f.prompts[0].parts[0].text.includes(token));
    } finally { await f.adapter.close(ready.session); }
  });
});

test('missing Canvas attachment support refuses startup and closes the exact acquired connection', async () => {
  await withStub(async () => {
    const f = adapterFixture();
    await assert.rejects(f.adapter.create(request));
    assert.deepEqual(f.operations, ['close']);
  });
});

test('failed Canvas attachment refuses session creation and closes exactly once', async () => {
  await withStub(async () => {
    const f = adapterFixture(async () => { throw new Error('synthetic attach refusal'); });
    await assert.rejects(f.adapter.create(request));
    assert.deepEqual(f.operations, ['attach', 'close']);
  });
});

test('an invalid explicit Canvas grant refuses before a connection is acquired', async () => {
  await withStub(async () => {
    const f = adapterFixture(async () => {});
    await assert.rejects(f.adapter.create({ ...request, mcpToken: '' }));
    assert.deepEqual(f.operations, []);
  });
});

test('ordinary OpenCode attaches only Exec\'s own server, never a Canvas descriptor', async () => {
  await withStub(async () => {
    const f = adapterFixture(async () => {});
    const ready = await f.adapter.create({ ...request, sessionMode: undefined, mcpToken: undefined });
    try {
      assert.deepEqual(f.operations, ['attach', 'create']);
      assert.deepEqual(f.attached, [{ name: 'exec', config: {
        type: 'local', command: ['/tmp/exec-mcp-fixture'],
        environment: {
          EXEC_MCP_SOCKET: '/tmp/exec-mcp-fixture.sock', EXEC_WORKSPACE_PATH: '/tmp/exec-canvas-fixture',
          EXEC_MCP_WORKSPACE_PATH: '/tmp/exec-canvas-fixture', EXEC_HARNESS_ID: 'opencode',
        },
      } }]);
    } finally { await f.adapter.close(ready.session); }
  });
});

for (const canvas of [true, false]) {
  test(`old OpenCode cleanup cannot close a same-id ${canvas ? 'Canvas' : 'ordinary'} replacement`, async () => {
    await withStub(async () => {
      const f = adapterFixture(async () => {});
      const input = canvas ? request : { ...request, sessionMode: undefined, mcpToken: undefined };
      const old = await f.adapter.create(request);
      await f.adapter.close(old.session);
      const current = await f.adapter.create(input);
      try {
        const operations = f.operations.length;
        await f.adapter.close(old.session);
        assert.equal(f.operations.length, operations);
        await f.adapter.send(current.session, 'exact replacement task');
        assert.equal(f.prompts.length, 1);
      } finally { await f.adapter.close(current.session); }
    });
  });
}
