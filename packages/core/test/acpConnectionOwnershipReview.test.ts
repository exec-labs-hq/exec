import assert from 'node:assert/strict';
import test from 'node:test';
import type * as acp from '@agentclientprotocol/sdk';
import { AdapterError, AdapterStartupCleanupError } from '../src/harness-host/adapter.js';
import { AcpPackAdapter } from '../src/harness-host/packs/acp/acpPackAdapter.js';
import type { AcpConnection } from '../src/harness-host/packs/acp/acpSessionSetup.js';
import { KIMI_CODE_CAPABILITIES } from '../src/harness-host/packs/kimi_code/capabilities.js';
import { canvasRequest, withCanvasEnvironment } from './canvasChildExitFixture.js';
import { reviewRequest } from './support/acpReviewFixtures.js';

for (const mode of ['canvas_scoped', 'tool_free_output'] as const) {
  for (const failure of ['previous', 'replacement'] as const) {
    test(`REV-003 ${mode} retains the exact ${failure} owner when physical close fails`, async () => {
      await withCanvasEnvironment(async () => {
        let released = false;
        const connections: AcpConnection[] = [];
        const adapter = new AcpPackAdapter({
          harnessId: 'review', displayName: 'Review Agent', adapterVersion: 'test',
          defaultExecutable: 'unused', acpArgs: [], capabilities: KIMI_CODE_CAPABILITIES,
          transcript: { harnessId: 'review', toolFallbackLabel: 'Tool' },
          dialect: { resolveLaunchArgs: ({ baseArgs }) => baseArgs },
          detect: async () => ({ installed: true }), configurationTargets: () => [],
        }, { emit: () => undefined, connectionFactory: async (_request, callbacks) => {
          const generation = connections.length + 1;
          const connection: AcpConnection = {
            client: {
              newSession: async () => ({ sessionId: 'native', models: {
                currentModelId: 'model', availableModels: [{ modelId: 'model', name: 'Model',
                  _meta: { reasoningEfforts: ['low', 'high'], reasoningEffort: 'low' },
                }],
              } } as acp.NewSessionResponse),
              resumeSession: async () => { throw new Error('Replacement setup failed'); },
              prompt: async () => ({ stopReason: 'end_turn' }), cancel: async () => undefined,
              close: () => callbacks.onClosed(),
            },
            close: async () => {
              const mustFail = failure === 'previous' ? generation === 1 : generation === 2;
              if (mustFail && !released) throw new Error('Child still alive');
            },
          };
          connections.push(connection);
          return connection;
        } });
        const ready = await adapter.create(mode === 'canvas_scoped'
          ? canvasRequest({ sessionMode: mode })
          : { ...reviewRequest, sessionMode: mode });
        adapter.bound(ready.session);
        try {
          await assert.rejects(adapter.send(ready.session, 'Change effort', { effort: 'high', execTurnId: 'ownership-turn' }),
            (error) => error instanceof AdapterError);
          assert.equal(Reflect.get(ready.session, 'closed'), true);
          const owner = connections[failure === 'previous' ? 0 : 1];
          assert.equal(Reflect.get(ready.session, 'connection'), owner, 'uncertain physical owner must remain reachable');
          assert.equal(Reflect.get(adapter, 'sessions').get(ready.session.sessionId), ready.session);
          await assert.rejects(adapter.close(ready.session), (error) => error instanceof AdapterError);
          assert.equal(Reflect.get(ready.session, 'connection'), owner);
          released = true;
          await adapter.close(ready.session);
          assert.equal(Reflect.get(ready.session, 'connection'), null);
          assert.equal(Reflect.get(adapter, 'sessions').has(ready.session.sessionId), false);
        } finally {
          released = true;
          await adapter.close(ready.session);
          for (const connection of connections) await connection.close();
        }
      });
    });
  }
}

test('REV-026 ordinary startup retains a failed physical close for later explicit cleanup', async () => {
  const { AcpStartupCleanupError } = await import('../src/harness-host/transport/acp.js');
  let released = false;
  const close = async () => { if (!released) throw new Error('Child still alive'); };
  const adapter = new AcpPackAdapter({ harnessId: 'review', displayName: 'Review Agent', adapterVersion: 'test',
    defaultExecutable: 'unused', acpArgs: [], capabilities: KIMI_CODE_CAPABILITIES,
    transcript: { harnessId: 'review', toolFallbackLabel: 'Tool' },
    detect: async () => ({ installed: true }), configurationTargets: () => [],
  }, { emit: () => undefined, connectionFactory: async () => {
    const attempt = close();
    await attempt.catch(() => undefined);
    throw new AcpStartupCleanupError('Startup failed', close, attempt);
  } });
  let cleanupOwner: AdapterStartupCleanupError | undefined;
  try {
    await assert.rejects(adapter.create(reviewRequest), (error) => {
      assert.ok(error instanceof AdapterStartupCleanupError);
      cleanupOwner = error;
      return true;
    });
    assert.ok(cleanupOwner);
    assert.equal(Reflect.get(adapter, 'sessions').get(reviewRequest.sessionId), cleanupOwner.cleanupSession);
    released = true;
    await adapter.close(cleanupOwner.cleanupSession);
    assert.equal(Reflect.get(adapter, 'sessions').has(reviewRequest.sessionId), false);
  } finally { released = true; if (cleanupOwner) await adapter.close(cleanupOwner.cleanupSession); }
});
