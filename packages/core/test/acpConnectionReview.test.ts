import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AdapterError, type AdapterEvent } from '../src/harness-host/adapter.js';
import { AcpPackAdapter } from '../src/harness-host/packs/acp/acpPackAdapter.js';
import { KIMI_CODE_CAPABILITIES } from '../src/harness-host/packs/kimi_code/capabilities.js';
import { reviewRequest } from './support/acpReviewFixtures.js';

const server = `
import readline from 'node:readline';
import { appendFileSync } from 'node:fs';
const [log, fail, effort] = process.argv.slice(2);
appendFileSync(log, JSON.stringify({ event: 'start', pid: process.pid, effort }) + '\\n');
process.on('exit', () => appendFileSync(log, JSON.stringify({ event: 'exit', pid: process.pid }) + '\\n'));
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    if (fail === 'open' && effort) return send(msg.id, { protocolVersion: 999 });
    return send(msg.id, { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } });
  }
  if (msg.method === 'session/new' || msg.method === 'session/resume') {
    if (fail === 'setup' && effort) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'Resume failed' } }) + '\\n');
      return;
    }
    return send(msg.id, { sessionId: 'native', models: {
      currentModelId: 'model', availableModels: [{ modelId: 'model', name: 'Model', _meta: {
        reasoningEfforts: ['low', 'high'], reasoningEffort: 'low' } }],
    } });
  }
  if (msg.method === 'session/prompt') return send(msg.id, { stopReason: 'end_turn' });
});
process.stdin.on('end', () => process.exit(0));
`;

for (const failure of ['', 'open', 'setup']) {
  test(`REV-003 real connection callbacks fence retirement and clean replacement (${failure || 'success'})`, { timeout: 7000 }, async () => {
    const temp = mkdtempSync(join(tmpdir(), 'exec-acp-replace-'));
    const script = join(temp, 'server.mjs');
    const log = join(temp, 'children.jsonl');
    writeFileSync(script, server);
    const events: AdapterEvent[] = [];
    const adapter = new AcpPackAdapter({
      harnessId: 'review', displayName: 'Review Agent', adapterVersion: 'test',
      defaultExecutable: process.execPath, acpArgs: [script, log, failure],
      capabilities: KIMI_CODE_CAPABILITIES,
      transcript: { harnessId: 'review', toolFallbackLabel: 'Tool' },
      dialect: { launchesWithModel: true, resolveLaunchArgs: ({ baseArgs, effort }) => [...baseArgs, ...(effort ? [effort] : [])] },
      detect: async () => ({ installed: true }), configurationTargets: () => [],
    }, { emit: (_sid, event) => events.push(event) });
    let ready;
    try {
      ready = await adapter.create({ ...reviewRequest, worktreePath: temp });
      adapter.bound(ready.session);
      if (failure) {
        await assert.rejects(adapter.send(ready.session, 'First', { effort: 'high', execTurnId: 'first' }),
          (error) => error instanceof AdapterError);
        assert.equal(Reflect.get(ready.session, 'closed'), true);
        assert.equal(Reflect.get(ready.session, 'connection'), null);
        await assert.rejects(adapter.send(ready.session, 'Retry'), (error) => error instanceof AdapterError && error.code === 'unknown_session');
      } else {
        await adapter.send(ready.session, 'First', { effort: 'high', execTurnId: 'first' });
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.equal(Reflect.get(ready.session, 'closed'), false);
        assert.equal(events.some((event) => event.event.kind === 'error'), false);
        await adapter.send(ready.session, 'Second', { effort: 'low', execTurnId: 'second' });
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.equal(Reflect.get(ready.session, 'closed'), false);
      }
    } finally {
      if (ready) {
        await adapter.close(ready.session);
        const remaining = Reflect.get(ready.session, 'connection');
        remaining?.client.close();
        await remaining?.close();
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      const children = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { event: string; pid: number });
      assert.ok(children.filter((event) => event.event === 'start').length >= 2, 'effort must really reopen a process');
      for (const child of children.filter((event) => event.event === 'start')) {
        assert.ok(children.some((event) => event.event === 'exit' && event.pid === child.pid), `child ${child.pid} leaked`);
      }
      rmSync(temp, { recursive: true, force: true });
    }
  });
}
