/**
 * Regression tests for Muse Code configuration detection, contributor-mode
 * compatibility on models without `-contributor` catalog slugs, environment
 * forwarding, and mid-session prompt recovery.
 */

import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import * as acp from '@agentclientprotocol/sdk';

import { buildAcpChildEnvironment } from '../src/harness-host/packs/acp/acpDialect.js';
import {
  detectMuseCode,
  MUSE_CODE_ACP_COMMAND,
  MUSE_CODE_ACP_DIALECT,
  MuseCodeAdapter,
  museCodeConfigurationTargets,
} from '../src/harness-host/packs/muse_code/index.js';

function createMuseFixtureHome(options: {
  configuredModel?: string;
  contributorModeEnabled?: boolean;
  includeAuthJson?: boolean;
  includeCatalog?: boolean;
} = {}): string {
  const home = mkdtempSync(join(tmpdir(), 'exec-muse-home-'));
  const configDir = join(home, '.config', 'muse');
  const catalogDir = join(home, '.local', 'share', 'muse', 'model-catalog');
  mkdirSync(configDir, { recursive: true });

  if (options.configuredModel !== undefined || options.contributorModeEnabled !== undefined) {
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({
        schema_version: 1,
        provider: 'meta',
        ...(options.configuredModel ? { model: options.configuredModel } : {}),
        ...(options.contributorModeEnabled !== undefined
          ? { contributor_mode_enabled: options.contributorModeEnabled }
          : {}),
      }),
    );
  }

  if (options.includeAuthJson) {
    writeFileSync(
      join(configDir, 'auth.json'),
      JSON.stringify({
        schema_version: 2,
        providers: { meta: { mechanism: 'oauth', storage: 'keychain' } },
      }),
    );
  }

  if (options.includeCatalog) {
    mkdirSync(catalogDir, { recursive: true });
    writeFileSync(
      join(catalogDir, 'meta__ptbh.json'),
      JSON.stringify({
        schema_version: 3,
        provider_id: 'meta',
        rows: [
          { model_id: 'muse-wonder-1.0', visibility: 'visible' },
          { model_id: 'muse-wonder-1.0-contributor', visibility: 'hidden' },
          { model_id: 'muse-ember-1.0', visibility: 'visible' },
          { model_id: 'muse-spark-1.3', visibility: 'visible' },
          { model_id: 'muse-spark-1.3-contributor', visibility: 'hidden' },
        ],
      }),
    );
  }

  return home;
}

test('detectMuseCode recognizes real settings.json, auth.json, and META_API_KEY instead of nonexistent config.json', async () => {
  const home = createMuseFixtureHome({
    configuredModel: 'muse-ember-1.0',
    contributorModeEnabled: true,
    includeAuthJson: true,
  });
  try {
    const detection = await detectMuseCode({
      homeDir: home,
      runVersion: async () => 'muse 1.4.20',
      sourceEnv: {},
    } as Parameters<typeof detectMuseCode>[0]);

    assert.equal(detection.installed, true);
    assert.equal(detection.version, '1.4.20');
    assert.equal(detection.configPath, join(home, '.config', 'muse', 'settings.json'));
    assert.equal(detection.configPresent, true);

    const targets = museCodeConfigurationTargets(detection);
    assert.equal(targets.find((t) => t.id === 'sign_in')?.satisfied, true);
    assert.equal(targets.find((t) => t.id === 'config_file')?.satisfied, true);
    assert.equal(
      targets.find((t) => t.id === 'config_file')?.location,
      join(home, '.config', 'muse', 'settings.json'),
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Muse Code disables contributor mode only for catalog models lacking a -contributor variant and forwards META_API_KEY', () => {
  const home = createMuseFixtureHome({
    configuredModel: 'muse-ember-1.0',
    contributorModeEnabled: true,
    includeCatalog: true,
  });
  try {
    const env = { HOME: home, META_API_KEY: 'meta-secret-key', XDG_DATA_HOME: join(home, '.local', 'share') };
    const childEnv = buildAcpChildEnvironment(undefined, MUSE_CODE_ACP_DIALECT, env);
    assert.equal(childEnv.env?.META_API_KEY, 'meta-secret-key');
    assert.equal(childEnv.env?.XDG_DATA_HOME, join(home, '.local', 'share'));

    // Default launch (modelId: null) inherits settings.json model = muse-ember-1.0 -> needs --contributor-mode off
    assert.deepEqual(
      MUSE_CODE_ACP_DIALECT.resolveLaunchArgs?.({
        baseArgs: MUSE_CODE_ACP_COMMAND,
        modelId: null,
        effort: null,
        env,
      } as Parameters<NonNullable<typeof MUSE_CODE_ACP_DIALECT.resolveLaunchArgs>>[0]),
      ['acp', '--trust-workspace', '--contributor-mode', 'off'],
    );

    // Explicit muse-ember-1.0 -> needs --contributor-mode off
    assert.deepEqual(
      MUSE_CODE_ACP_DIALECT.resolveLaunchArgs?.({
        baseArgs: MUSE_CODE_ACP_COMMAND,
        modelId: 'muse-ember-1.0',
        effort: 'high',
        env,
      } as Parameters<NonNullable<typeof MUSE_CODE_ACP_DIALECT.resolveLaunchArgs>>[0]),
      ['acp', '--trust-workspace', '--contributor-mode', 'off', '--model', 'muse-ember-1.0', '-c', 'reasoning_effort="high"'],
    );

    // muse-wonder-1.0 has muse-wonder-1.0-contributor in catalog -> preserves user's contributor mode
    assert.deepEqual(
      MUSE_CODE_ACP_DIALECT.resolveLaunchArgs?.({
        baseArgs: MUSE_CODE_ACP_COMMAND,
        modelId: 'muse-wonder-1.0',
        effort: null,
        env,
      } as Parameters<NonNullable<typeof MUSE_CODE_ACP_DIALECT.resolveLaunchArgs>>[0]),
      ['acp', '--trust-workspace', '--model', 'muse-wonder-1.0'],
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('MuseCodeAdapter transparently recovers with --contributor-mode off when a catalog model fails prompt with contributor 404', async () => {
  const durableEvents: string[] = [];
  const assistantTexts: string[] = [];
  const resumedSessions: string[] = [];
  let connectionCount = 0;
  const settled = new EventEmitter();

  const muse = new MuseCodeAdapter({
    emit: () => undefined,
    emitV2: {
      emitDurable: async (_sid, ev) => {
        if (ev.event.kind === 'turn') {
          durableEvents.push(`turn:${ev.event.status}`);
          if (ev.event.status !== 'started') settled.emit('done');
        }
        if (ev.event.kind === 'error') durableEvents.push(`error:${ev.event.failure.message}`);
        if (ev.event.kind === 'item_upsert' && ev.event.semanticType === 'assistant.message') {
          const block = ev.event.blocks[0];
          if (block && block.storage.kind === 'inline_text') assistantTexts.push(block.storage.text);
        }
      },
      emitCoalesced: () => undefined,
      tryEmitTransient: () => true,
    },
    detectFn: async () => ({ installed: true, version: '1.4.20', configPath: '/tmp/m', configPresent: true }),
    connectionFactory: async (_req, callbacks) => {
      connectionCount += 1;
      const attempt = connectionCount;
      return {
        client: {
          initializeResult: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
          } as unknown as acp.InitializeResponse,
          newSession: async () => ({
            sessionId: 'muse-session-404',
            configOptions: [
              {
                id: 'model',
                name: 'Model',
                category: 'model',
                type: 'select',
                currentValue: 'muse-ember-1.0',
                options: [
                  { value: 'muse-wonder-1.0', name: 'muse-wonder-1.0' },
                  { value: 'muse-ember-1.0', name: 'muse-ember-1.0' },
                ],
              },
            ],
          } as unknown as acp.NewSessionResponse),
          resumeSession: async (req) => {
            resumedSessions.push(req.sessionId);
            return {
              configOptions: [
                {
                  id: 'model',
                  name: 'Model',
                  category: 'model',
                  type: 'select',
                  currentValue: 'muse-ember-1.0',
                  options: [
                    { value: 'muse-wonder-1.0', name: 'muse-wonder-1.0' },
                    { value: 'muse-ember-1.0', name: 'muse-ember-1.0' },
                  ],
                },
              ],
            } as unknown as acp.ResumeSessionResponse;
          },
          prompt: async (req) => {
            if (attempt === 1) {
              throw new acp.RequestError(
                -32603,
                'model `muse-ember-1.0` does not exist or you lack access [request_id=72b20019-26ea-406f-b8f2-017d3a9e5cbd]',
              );
            }
            await callbacks.onSessionUpdate({
              sessionId: req.sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                messageId: 'msg-recovered',
                content: { type: 'text', text: 'Alibaba released Qwen3.' },
              } as unknown as acp.SessionUpdate,
            });
            return { stopReason: 'end_turn' as const };
          },
          cancel: async () => undefined,
          close: () => undefined,
        },
        close: async () => undefined,
      };
    },
  });

  const ready = await muse.create({
    bindingGeneration: 1,
    sessionId: 'conv-41fddcc9',
    threadId: 'thread-41fddcc9',
    worktreePath: '/tmp/wt',
    transcriptProtocol: 'v2',
  });
  muse.bound(ready.session);
  const settledPromise = once(settled, 'done');
  await muse.send(ready.session, 'Verify the latest model released by the company Alibaba.', {
    execTurnId: 'turn-f342f8a5',
  });

  await settledPromise;

  assert.equal(connectionCount, 2);
  assert.deepEqual(resumedSessions, ['muse-session-404']);
  assert.deepEqual(assistantTexts, ['Alibaba released Qwen3.']);
  assert.deepEqual(durableEvents, ['turn:started', 'turn:completed']);
});
