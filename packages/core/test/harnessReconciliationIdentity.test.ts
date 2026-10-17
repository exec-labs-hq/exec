import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HarnessAdapter } from '../src/harness-host/adapter.js';
import { HarnessHost } from '../src/harness-host/host.js';
import { decodeHostFrame } from '../src/harness-host/codec.js';
import type { HarnessCapabilities, HarnessHostToHost } from '../src/harness-host/protocol.js';

test('reconciliation rejects malformed optional native turn identity at ingress', () => {
  for (const nativeTurnId of [null, 7, '', 'x'.repeat(1025)]) {
    const result = decodeHostFrame(JSON.stringify({ t: 'request', id: 'restore', payload: {
      op: 'session.reconcile', sessionId: 'conversation', execTurnId: 'exec-original',
      nativeTurnId, reason: 'host_restart',
    } }));
    assert.equal(result.ok, false, `invalid native turn ${JSON.stringify(nativeTurnId)} was admitted`);
  }
});

test('generated reconciliation request forwards the exact persisted native turn', async () => {
  const capabilities: HarnessCapabilities = {
    authentication: 'none', modelSelection: 'none', commandDiscovery: 'none',
    executableCommands: false, approvals: 'none', persistentSessions: true,
    interrupt: true, questions: false, pluginsOrExtensions: false,
    terminalAssistantContract: 'optional', nativeReconciliation: 'full',
  };
  const received: Array<{ exec: string; native: string | undefined }> = [];
  const adapter: HarnessAdapter = {
    harnessId: 'fixture', adapterVersion: 'fixture/1', supportedTranscriptProtocols: ['v2'],
    detect: async () => ({
      harnessId: 'fixture', displayName: 'Fixture', tier: 'A', installation: 'installed',
      authentication: 'authenticated', readiness: 'ready', capabilities,
      detected: true, configuration: [], adapterVersion: 'fixture/1', models: [],
    }),
    create: async (request) => ({
      session: { sessionId: request.sessionId, bindingGeneration: request.bindingGeneration,
        nativeSessionId: 'native-session', worktreePath: request.worktreePath,
        modelId: null, transcriptProtocol: 'v2' },
      capabilities, models: [], commands: [],
    }),
    resume: async () => { throw new Error('not used by this fixture'); },
    send: async () => {}, invokeCommand: async () => {}, respond: async () => {},
    interrupt: async () => {}, close: async () => {},
    probeConfiguration: async () => { throw new Error('not used by this fixture'); },
    reconcile: async (_session, exec, _reason, native) => { received.push({ exec, native }); },
  };
  const frames: HarnessHostToHost[] = [];
  const host = new HarnessHost({
    hostVersion: 'fixture/1', adapters: [adapter],
    transport: { send: (frame) => { frames.push(frame); }, log: () => {} },
  });
  await host.handleLine(JSON.stringify({ t: 'request', id: 'create', payload: {
    op: 'session.create', sessionId: 'conversation', threadId: 'thread', harnessId: 'fixture',
    worktreePath: '/tmp/fixture', transcriptProtocol: 'v2',
  } }));
  await host.handleLine(JSON.stringify({ t: 'request', id: 'restore', payload: {
    op: 'session.reconcile', sessionId: 'conversation', execTurnId: 'exec-original',
    nativeTurnId: 'native-original', reason: 'host_restart',
  } }));
  await host.shutdown();
  assert.deepEqual(received, [{ exec: 'exec-original', native: 'native-original' }]);
  const response = frames.find((frame) => frame.t === 'response' && frame.id === 'restore');
  assert.equal(response?.t === 'response' && response.ok, true);
});
