/**
 * Unit tests for ACP managed packs (`cursor`, `muse_code`, `hermes`, `omp`,
 * `copilot`, `grok_build`) and their vendor dialect hooks.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import * as acp from '@agentclientprotocol/sdk';

import { AdapterError } from '../src/harness-host/adapter.js';
import { buildAcpChildEnvironment } from '../src/harness-host/packs/acp/acpDialect.js';
import { COPILOT_ACP_DIALECT } from '../src/harness-host/packs/copilot/index.js';
import { CURSOR_ACP_COMMAND, CursorAdapter } from '../src/harness-host/packs/cursor/index.js';
import { GrokBuildAdapter } from '../src/harness-host/packs/grok_build/index.js';
import { HERMES_ACP_COMMAND, HermesAdapter } from '../src/harness-host/packs/hermes/index.js';
import { OMP_ACP_COMMAND, OMP_ACP_DIALECT } from '../src/harness-host/packs/omp/index.js';
import { MUSE_CODE_ACP_COMMAND, MuseCodeAdapter } from '../src/harness-host/packs/muse_code/index.js';

test('Cursor, Muse Code, Hermes, and OMP expose audited ACP commands and session catalogs', async () => {
  assert.deepEqual(CURSOR_ACP_COMMAND, ['acp']);
  assert.deepEqual(MUSE_CODE_ACP_COMMAND, ['acp', '--trust-workspace']);
  assert.deepEqual(HERMES_ACP_COMMAND, ['acp', '--accept-hooks']);
  assert.deepEqual(OMP_ACP_COMMAND, ['acp']);

  let selectedMode = '';
  const cursor = new CursorAdapter({
    emit: () => undefined,
    detectFn: async () => ({ installed: true, version: '1.0.0', settingsPath: '/tmp/c', settingsPresent: true }),
    connectionFactory: async () => ({
      client: {
        initializeResult: { protocolVersion: 1, agentCapabilities: { loadSession: true } },
        newSession: async () => ({ sessionId: 'cur-1', configOptions: [] }),
        resumeSession: async () => { throw new Error('must use loadSession when resume capability absent'); },
        loadSession: async () => ({ modes: { currentModeId: 'agent', availableModes: [{ id: 'plan', name: 'Plan' }] } }),
        setSessionMode: async (_sid, modeId) => { selectedMode = modeId; return {}; },
        prompt: async () => ({ stopReason: 'end_turn' as const }),
        cancel: async () => undefined,
        close: () => undefined,
      },
      close: async () => undefined,
    }),
  });
  const cursorResumed = await cursor.resume({
    bindingGeneration: 1,
    sessionId: 'cur-conv',
    threadId: 't1',
    worktreePath: '/tmp/wt',
    nativeSessionId: 'cur-saved',
    filePolicy: 'read_only',
  });
  assert.equal(cursorResumed.session.nativeSessionId, 'cur-saved');
  assert.equal(selectedMode, 'plan');

  let setModel = '';
  const muse = new MuseCodeAdapter({
    emit: () => undefined,
    detectFn: async () => ({ installed: true, version: '1.4.18', configPath: '/tmp/m', configPresent: true }),
    connectionFactory: async () => ({
      client: {
        newSession: async () => ({
          sessionId: 'muse-1',
          models: {
            currentModelId: 'muse-spark-1.2',
            availableModels: [
              { modelId: 'muse-spark-1.2', name: 'Muse Spark 1.2' },
              { modelId: 'muse-spark-1.3', name: 'Muse Spark 1.3' },
            ],
          },
        } as acp.NewSessionResponse),
        resumeSession: async () => ({}),
        setSessionModel: async (_sid, modelId) => { setModel = modelId; return {}; },
        prompt: async () => ({ stopReason: 'end_turn' as const }),
        cancel: async () => undefined,
        close: () => undefined,
      },
      close: async () => undefined,
    }),
  });
  const museReady = await muse.create({
    bindingGeneration: 1,
    sessionId: 'muse-conv',
    threadId: 't1',
    worktreePath: '/tmp/wt',
    modelId: 'muse-spark-1.3',
  });
  assert.deepEqual(museReady.models.map((m) => m.id), ['muse-spark-1.2', 'muse-spark-1.3']);
  assert.deepEqual(museReady.models[1]?.efforts?.map((e) => e.id), ['minimal', 'low', 'medium', 'high', 'xhigh']);
  assert.equal(setModel, 'muse-spark-1.3');

});

test('Hermes retries non-interactive authenticate on -32000 while terminal-only auth surfaces needs_sign_in', async () => {
  const authenticated: string[] = [];
  let attempts = 0;
  const hermes = new HermesAdapter({
    emit: () => undefined,
    connectionFactory: async () => ({
      client: {
        initializeResult: {
          protocolVersion: 1,
          authMethods: [
            { id: 'oauth-browser', name: 'Browser', type: 'terminal', args: [] } as unknown as acp.AuthMethod,
            { id: 'openai-api', name: 'OpenAI Key', type: 'agent' } as unknown as acp.AuthMethod,
          ],
        },
        authenticate: async (methodId) => { authenticated.push(methodId); return {}; },
        newSession: async () => {
          attempts += 1;
          if (attempts === 1) throw new acp.RequestError(-32000, 'Authentication required');
          return { sessionId: 'hermes-native-1', configOptions: [] };
        },
        resumeSession: async () => ({}),
        prompt: async () => ({ stopReason: 'end_turn' as const }),
        cancel: async () => undefined,
        close: () => undefined,
      },
      close: async () => undefined,
    }),
  });

  const ready = await hermes.create({
    bindingGeneration: 1,
    sessionId: 'hermes-1',
    threadId: 't1',
    worktreePath: '/tmp/wt',
  });
  assert.equal(ready.session.nativeSessionId, 'hermes-native-1');
  assert.deepEqual(authenticated, ['openai-api']);

  const cursorSignedOut = new CursorAdapter({
    emit: () => undefined,
    connectionFactory: async () => ({
      client: {
        initializeResult: {
          protocolVersion: 1,
          authMethods: [{ id: 'cursor-login', name: 'Login', type: 'terminal', args: [] } as unknown as acp.AuthMethod],
        },
        authenticate: async () => { throw new Error('must never invoke terminal auth'); },
        newSession: async () => { throw new acp.RequestError(-32000, 'Authentication required'); },
        resumeSession: async () => ({}),
        prompt: async () => ({ stopReason: 'end_turn' as const }),
        cancel: async () => undefined,
        close: () => undefined,
      },
      close: async () => undefined,
    }),
  });

  await assert.rejects(
    cursorSignedOut.create({ bindingGeneration: 1, sessionId: 'cur-auth', threadId: 't1', worktreePath: '/tmp/wt' }),
    (err: unknown) => err instanceof AdapterError && err.code === 'needs_sign_in' && !err.message.includes('—'),
  );
});

test('Copilot, OMP, and Grok dialects normalize tool outputs, env flags, and initialize._meta catalogs', async () => {
  const copilotEnv = buildAcpChildEnvironment(undefined, COPILOT_ACP_DIALECT, {
    COPILOT_ALLOW_ALL: '1',
    COPILOT_HOME: '/tmp/copilot',
  });
  assert.equal(copilotEnv.env?.COPILOT_ALLOW_ALL, undefined);
  assert.deepEqual(copilotEnv.scrubEnvKeys, ['COPILOT_ALLOW_ALL']);

  const copilotUpdate = COPILOT_ACP_DIALECT.normalizeToolUpdate?.({
    toolCallId: 'sh-1',
    rawOutput: {
      content: 'ok-line\n<shellId: s99 completed with exit code 0>',
      contents: [{ type: 'shell_exit', exitCode: 0 }],
    },
    content: [
      { type: 'content', content: { type: 'text', text: 'ok-line\n<shellId: s99 completed with exit code 0>' } },
    ],
  });
  assert.deepEqual(copilotUpdate?.rawOutput, { stdout: 'ok-line', exitCode: 0 });
  assert.deepEqual(copilotUpdate?.content, []);

  const ompEnv = buildAcpChildEnvironment(undefined, OMP_ACP_DIALECT);
  assert.equal(ompEnv.env?.PI_NO_PTY, '1');
  const ompUpdate = OMP_ACP_DIALECT.normalizeToolUpdate?.({
    toolCallId: 'omp-bash-1',
    status: 'completed',
    content: [
      { type: 'content', content: { type: 'text', text: '$ echo hi' } },
      { type: 'content', content: { type: 'text', text: 'hi\n\nCommand exited with code 0\n\nWall time: 0.2 seconds' } },
    ],
    rawOutput: {
      content: [{ type: 'text', text: 'hi\n\nCommand exited with code 0\n\nWall time: 0.2 seconds' }],
      details: { exitCode: 0, wallTimeMs: 200 },
    },
  });
  assert.deepEqual(ompUpdate?.content, []);
  const ompRaw = ompUpdate?.rawOutput as Record<string, unknown> | undefined;
  assert.equal(ompRaw?.stdout, 'hi');
  assert.equal(ompRaw?.exitCode, 0);

  const grok = new GrokBuildAdapter({
    emit: () => undefined,
    detectFn: async () => ({ installed: true, version: '1.0.77', configPath: '/tmp/g', configPresent: true }),
    connectionFactory: async () => ({
      client: {
        initializeResult: {
          protocolVersion: 1,
          _meta: {
            availableCommands: [{ name: 'compact', description: 'Compact context' }],
            modelState: {
              currentModelId: 'grok-4',
              availableModels: [{
                modelId: 'grok-4',
                name: 'Grok 4',
                _meta: {
                  supportsReasoningEffort: true,
                  reasoningEffort: 'medium',
                  reasoningEfforts: ['low', 'medium', 'high'],
                },
              }],
            },
          },
        },
        newSession: async () => ({ sessionId: 'grok-s1', configOptions: [] }),
        resumeSession: async () => ({}),
        prompt: async () => ({ stopReason: 'end_turn' as const }),
        cancel: async () => undefined,
        close: () => undefined,
      },
      close: async () => undefined,
    }),
  });
  const grokReady = await grok.create({
    bindingGeneration: 1,
    sessionId: 'grok-c1',
    threadId: 't1',
    worktreePath: '/tmp/wt',
    modelId: 'grok-4',
  });
  assert.equal(grokReady.models[0]?.id, 'grok-4');
  assert.deepEqual(grokReady.models[0]?.efforts?.map((e) => e.id), ['low', 'medium', 'high']);
  assert.equal(grokReady.commands[0]?.slash, '/compact');
});
