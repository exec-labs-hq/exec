/**
 * Regression tests for OMP existing-connection detection, fast tool-free ping
 * launch args (skipping OMP's markdown-drafting Plan mode), and synthetic
 * provider API error extraction.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { MAX_FRAME_BYTES } from '../src/harness-host/codec.js';
import { HarnessHost } from '../src/harness-host/host.js';
import { HarnessOutboundArbiter } from '../src/harness-host/outboundArbiter.js';
import {
  applyAcpSessionPreferences,
  extractAcpCatalog,
} from '../src/harness-host/packs/acp/acpConfigCatalog.js';
import type { HarnessAdapter } from '../src/harness-host/adapter.js';
import type { HarnessHostToHost, HarnessModel } from '../src/harness-host/protocol.js';
import {
  OMP_ACP_DIALECT,
  OMP_TOOL_FREE_ACP_ARGS,
  extractOmpSyntheticTurnError,
} from '../src/harness-host/packs/omp/dialect.js';
import { detectOmp, ompConfigurationTargets } from '../src/harness-host/packs/omp/settings.js';

test('OMP tool_free_output uses zero-tool CLI flags and skips Plan mode', async () => {
  assert.deepEqual(OMP_ACP_DIALECT.toolFreeLaunchArgs, OMP_TOOL_FREE_ACP_ARGS);
  assert.equal(OMP_ACP_DIALECT.skipPlanModeWhenToolFree, true);

  let setModeCalled = false;
  await applyAcpSessionPreferences({
    client: {
      setSessionMode: async () => {
        setModeCalled = true;
        return {};
      },
    },
    sessionId: 'omp-tf-1',
    displayName: 'OMP',
    request: { sessionMode: 'tool_free_output' },
    catalog: {
      models: [],
      selectedModelId: null,
      modelConfigId: null,
      thoughtConfigId: null,
      currentEffort: null,
      planModeTarget: { kind: 'mode', modeId: 'plan' },
    },
    skipPlanModeWhenToolFree: OMP_ACP_DIALECT.skipPlanModeWhenToolFree,
  });
  assert.equal(setModeCalled, false);

  await applyAcpSessionPreferences({
    client: {
      setSessionMode: async () => {
        setModeCalled = true;
        return {};
      },
    },
    sessionId: 'omp-ro-1',
    displayName: 'OMP',
    request: { filePolicy: 'read_only' },
    catalog: {
      models: [],
      selectedModelId: null,
      modelConfigId: null,
      thoughtConfigId: null,
      currentEffort: null,
      planModeTarget: { kind: 'mode', modeId: 'plan' },
    },
    skipPlanModeWhenToolFree: OMP_ACP_DIALECT.skipPlanModeWhenToolFree,
  });
  assert.equal(setModeCalled, true);
});

test('OMP detects existing shell provider credentials and strips local paths from synthetic API errors', async () => {
  const detected = await detectOmp({
    homeDir: '/Users/example',
    runVersion: async () => 'omp v18.18.6',
    fileExists: async () => false,
    sourceEnv: { GEMINI_API_KEY: 'gem-1' },
  });
  const signInTarget = ompConfigurationTargets(detected).find((t) => t.id === 'sign_in');
  assert.equal(signInTarget?.satisfied, true);
  assert.match(signInTarget?.detail ?? '', /Provider credentials detected/i);

  assert.equal(
    extractOmpSyntheticTurnError('Google API error (401): API key not valid.\nraw-http-request=/tmp/req.json'),
    'Google API error (401): API key not valid.',
  );
  assert.equal(extractOmpSyntheticTurnError('OK'), null);
});

function makeLargeCatalog(count: number): HarnessModel[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: idx === 0 ? 'google/gemini-4-carbon' : `openrouter/vendor-${idx}/model-name-${idx}`,
    displayName: idx === 0 ? 'Gemini 4 Carbon' : `OpenRouter Model ${idx} Extended Edition`,
    isDefault: idx === 0,
    description: idx === 0 ? 'google/gemini-4-carbon' : `openrouter/vendor-${idx}/model-name-${idx}`,
    efforts: [
      { id: 'off' },
      { id: 'auto', description: 'Auto-detect per prompt' },
      { id: 'minimal' },
      { id: 'low' },
      { id: 'medium' },
      { id: 'high' },
    ],
    defaultEffort: idx === 0 ? 'high' : 'medium',
  }));
}

test('HarnessHost + HarnessOutboundArbiter delivers 700-model OMP session.ready & models.list and bounds huge catalogs under MAX_FRAME_BYTES', async () => {
  const sentLines: string[] = [];
  const arbiter = new HarnessOutboundArbiter({
    writable: true,
    write: (line) => {
      sentLines.push(line);
      return true;
    },
    once: () => undefined,
    off: () => undefined,
  });

  const models700 = makeLargeCatalog(700);
  let closeCount = 0;
  const fakeOmp: HarnessAdapter = {
    harnessId: 'omp',
    adapterVersion: 'omp-acp-v1',
    supportsToolFreeOutput: true,
    detect: async () => ({
      harnessId: 'omp',
      displayName: 'OMP',
      tier: 'A',
      detected: true,
      readiness: 'ready',
      capabilities: {
        authentication: 'native_cli',
        modelSelection: 'in_session',
        commandDiscovery: 'dynamic',
        executableCommands: true,
        approvals: 'native_interactive',
        persistentSessions: true,
        interrupt: true,
        questions: false,
        pluginsOrExtensions: true,
        terminalAssistantContract: 'required',
        nativeReconciliation: 'none',
      },
      configuration: [],
      adapterVersion: 'omp-acp-v1',
      models: [],
    }),
    create: async (req) => ({
      session: { sessionId: req.sessionId, bindingGeneration: req.bindingGeneration ?? 1, worktreePath: req.worktreePath, nativeSessionId: 'native-omp-1', modelId: 'google/gemini-4-carbon' },
      capabilities: (await fakeOmp.detect({})).capabilities,
      models: models700,
      commands: [],
    }),
    resume: async () => { throw new Error('unused'); },
    send: async () => undefined,
    invokeCommand: async () => undefined,
    respond: async () => undefined,
    interrupt: async () => undefined,
    close: async () => { closeCount += 1; },
    probeConfiguration: async () => { throw new Error('unused'); },
  };

  const host = new HarnessHost({
    hostVersion: 'test',
    adapters: [fakeOmp],
    transport: {
      log: () => undefined,
      send: (frame: HarnessHostToHost, priority) => arbiter.sendControl(JSON.stringify(frame), priority),
    },
  });

  await host.handleLine(JSON.stringify({
    t: 'request',
    id: 'create-700',
    payload: {
      op: 'session.create',
      sessionId: 'ping-omp-700',
      threadId: 'ping-omp-700',
      harnessId: 'omp',
      worktreePath: '/tmp',
      transcriptProtocol: 'v1',
      sessionMode: 'tool_free_output',
    },
  }));
  const createResp = JSON.parse(sentLines[0] ?? '{}');
  assert.equal(createResp.ok, true, `expected session.ready to succeed: ${sentLines[0]}`);
  assert.equal(createResp.payload.op, 'session.ready');
  assert.equal(createResp.payload.models.length, 700);

  await host.handleLine(JSON.stringify({
    t: 'request',
    id: 'close-700',
    payload: { op: 'session.close', sessionId: 'ping-omp-700' },
  }));
  assert.equal(closeCount, 1);

  // Huge 3,000-model ACP snapshot stays bounded under MAX_FRAME_BYTES with default model preserved
  const hugeCatalog = extractAcpCatalog({
    configOptions: [],
    sessionModels: {
      currentModelId: 'openrouter/featured/model-2999',
      availableModels: Array.from({ length: 3000 }, (_, i) => ({
        modelId: i === 2999 ? 'openrouter/featured/model-2999' : `openrouter/provider-${i}/model-${i}`,
        name: `Provider ${i} Model ${i} Long Display Name`,
        description: `openrouter/provider-${i}/model-${i}`,
        _meta: { reasoningEfforts: ['low', 'medium', 'high'] },
      })),
    },
    initModels: [],
  });
  assert.equal(hugeCatalog.models[0]?.id, 'openrouter/featured/model-2999');
  assert.ok(Buffer.byteLength(JSON.stringify(hugeCatalog.models), 'utf8') < MAX_FRAME_BYTES - 64 * 1024);
});

test('HarnessHost closes newly bound session when transport.send rejects on session.ready', async () => {
  let closed = 0;
  const frames: HarnessHostToHost[] = [];
  const fakeAdapter: HarnessAdapter = {
    harnessId: 'omp',
    adapterVersion: 'omp-acp-v1',
    detect: async () => ({
      harnessId: 'omp',
      displayName: 'OMP',
      tier: 'A',
      detected: true,
      readiness: 'ready',
      capabilities: {
        authentication: 'native_cli',
        modelSelection: 'in_session',
        commandDiscovery: 'none',
        executableCommands: false,
        approvals: 'none',
        persistentSessions: true,
        interrupt: true,
        questions: false,
        pluginsOrExtensions: false,
        terminalAssistantContract: 'optional',
        nativeReconciliation: 'none',
      },
      configuration: [],
      adapterVersion: 'omp-acp-v1',
      models: [],
    }),
    create: async (req) => ({
      session: { sessionId: req.sessionId, bindingGeneration: req.bindingGeneration ?? 1, worktreePath: req.worktreePath, nativeSessionId: 'n-1', modelId: 'm-1' },
      capabilities: (await fakeAdapter.detect({})).capabilities,
      models: [],
      commands: [],
    }),
    resume: async () => { throw new Error('unused'); },
    send: async () => undefined,
    invokeCommand: async () => undefined,
    respond: async () => undefined,
    interrupt: async () => undefined,
    close: async () => { closed += 1; },
    probeConfiguration: async () => { throw new Error('unused'); },
  };

  const host = new HarnessHost({
    hostVersion: 'test',
    adapters: [fakeAdapter],
    transport: {
      log: () => undefined,
      send: async (frame) => {
        if (frame.t === 'response' && frame.ok) {
          throw new Error('simulated control frame transport failure');
        }
        frames.push(frame);
      },
    },
  });

  await host.handleLine(JSON.stringify({
    t: 'request',
    id: 'req-fail-send',
    payload: {
      op: 'session.create',
      sessionId: 'orphan-test-1',
      threadId: 'orphan-test-1',
      harnessId: 'omp',
      worktreePath: '/tmp',
      transcriptProtocol: 'v1',
    },
  }));

  assert.equal(closed, 1, 'newly bound session must be closed when session.ready send fails');
  assert.equal(frames.length, 1);
  assert.equal(frames[0]?.t, 'response');
  if (frames[0]?.t === 'response') assert.equal(frames[0].ok, false);
});
