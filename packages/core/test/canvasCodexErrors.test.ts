import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { CodexAdapter } from '../src/harness-host/packs/codex/index.js';
import { ReplayChannel } from './integration/canvasCodexReplay.js';

const CAPABILITY = 'OwnedCanvasFailureCapability';
const captures = ['handshake', 'turn'].map(name => readFileSync(
  join(import.meta.dirname, 'golden/codex', `${name}.ndjson`), 'utf8').trim().split('\n'));

for (const failure of ['initialize', 'thread/start', 'model/list', 'turn/start',
  'turn/interrupt', 'error', 'exit']) {
  test(`scoped Codex ${failure} never publishes a vendor credential`, async () => {
    const environment = { EXEC_MCP_COMMAND: '/tmp/owned-canvas-stub',
      EXEC_MCP_SOCKET: '/tmp/owned-canvas.sock', EXEC_MCP_TOKEN: 'AmbientCapability' };
    const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
    const stderr = process.stderr.write;
    const diagnostics: string[] = [];
    const events: unknown[] = [];
    const failures: unknown[] = [];
    const channel = new ReplayChannel(captures);
    const adapter = new CodexAdapter({ emit: (_id, event) => events.push(event),
      channelFactory: () => channel });
    let ready: Awaited<ReturnType<CodexAdapter['create']>> | undefined;
    Object.assign(process.env, environment);
    process.stderr.write = chunk => { diagnostics.push(String(chunk)); return true; };
    try {
      if (['initialize', 'thread/start', 'model/list'].includes(failure)) {
        channel.failMethods.set(failure, { code: -1, message: `Vendor failure ${CAPABILITY}` });
      }
      try {
        ready = await adapter.create({ sessionId: 'b94b18a2-4e10-4c23-a2ab-a5e7ed0eea23',
          threadId: 'owned-thread', worktreePath: '/tmp/owned-worktree', bindingGeneration: 1,
          sessionMode: 'canvas_scoped', mcpToken: CAPABILITY });
      } catch (error) {
        assert.ok(error instanceof Error);
        failures.push(error.message);
      }
      if (ready && failure === 'turn/start') {
        channel.failMethods.set(failure, { code: -1, message: `Vendor failure ${CAPABILITY}` });
        await adapter.send(ready.session, 'Make the title larger.').catch(error => failures.push(error.message));
      } else if (ready && failure === 'turn/interrupt') {
        await adapter.send(ready.session, 'Make the title larger.');
        channel.failMethods.set(failure, { code: -1, message: `Vendor failure ${CAPABILITY}` });
        await adapter.interrupt(ready.session).catch(error => failures.push(error.message));
      } else if (ready && failure === 'error') {
        channel.emitRaw({ method: 'error', params: { message: `Vendor failure ${CAPABILITY}` } });
      } else if (ready && failure === 'exit') {
        channel.exit(`Vendor failure ${CAPABILITY}`);
      }
      await new Promise<void>(resolve => setImmediate(resolve));
      const observed = JSON.stringify({ diagnostics, events, failures });
      assert.ok(!observed.includes(CAPABILITY), observed);
      if (failure === 'model/list') assert.equal(ready?.models.length, 0);
      if (['initialize', 'thread/start', 'turn/start', 'turn/interrupt'].includes(failure)) {
        assert.equal(failures.length, 1, 'the actual adapter failure path must be reached');
      }
      if (failure === 'error') assert.ok(events.some(event =>
        typeof event === 'object' && event !== null && 'event' in event &&
        (event as { event: { kind: string } }).event.kind === 'error'));
      if (failure === 'exit') assert.ok(diagnostics.length > 0);
    } finally {
      if (ready) await adapter.close(ready.session);
      process.stderr.write = stderr;
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });
}
