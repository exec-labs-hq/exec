/**
 * Regression tests for Managed Chat Agent model loading, reasoning-effort selection,
 * auth fallbacks, Copilot Free vs Paid catalog filtering, and mid-turn crash settlement.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type * as acp from '@agentclientprotocol/sdk';

import { extractAcpCatalog, applyAcpSessionPreferences, applyAcpTurnEffort } from '../src/harness-host/packs/acp/acpConfigCatalog.js';
import { buildAcpChildEnvironment } from '../src/harness-host/packs/acp/acpDialect.js';
import { toAcpAdapterError } from '../src/harness-host/packs/acp/acpSessionSetup.js';
import { ANTIGRAVITY_ACP_DIALECT } from '../src/harness-host/packs/antigravity_cli/dialect.js';
import { COPILOT_ACP_DIALECT, COPILOT_CAPABILITIES } from '../src/harness-host/packs/copilot/index.js';
import { COPILOT_AUTO_MODEL, fetchCopilotPlanModels, parseCopilotApiModelsPayload } from '../src/harness-host/packs/copilot/modelCatalog.js';
import { CURSOR_ACP_DIALECT } from '../src/harness-host/packs/cursor/adapter.js';
import { resolveCursorChildEnv } from '../src/harness-host/packs/cursor/cursorAuth.js';
import { applyEffortToHermesYaml, createHermesSessionConfigOverlay, enrichHermesModelsWithEfforts } from '../src/harness-host/packs/hermes/reasoningEffort.js';
import { KIMI_CODE_ACP_DIALECT } from '../src/harness-host/packs/kimi_code/adapter.js';
import { MUSE_CODE_ACP_COMMAND, MUSE_CODE_ACP_DIALECT, MuseCodeAdapter } from '../src/harness-host/packs/muse_code/index.js';
import { OMP_ACP_DIALECT } from '../src/harness-host/packs/omp/dialect.js';

test('Antigravity forwards GEMINI_API_KEY only when settings.json selects an API-key provider and derives per-model efforts', () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-test-'));
  try {
    // OAuth mode (no modelProvider): scrubs GEMINI_API_KEY
    const oauthEnv = buildAcpChildEnvironment(undefined, ANTIGRAVITY_ACP_DIALECT, {
      HOME: home,
      GEMINI_API_KEY: 'must-scrub',
    });
    assert.equal(oauthEnv.env?.GEMINI_API_KEY, undefined);
    assert.deepEqual(oauthEnv.scrubEnvKeys, ['GEMINI_API_KEY', 'GOOGLE_API_KEY']);

    // API-key mode (modelProvider: "gemini"): forwards GEMINI_API_KEY
    const cfgDir = join(home, '.gemini', 'antigravity-cli');
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(join(cfgDir, 'settings.json'), JSON.stringify({ modelProvider: 'gemini' }));
    const keyEnv = buildAcpChildEnvironment(undefined, ANTIGRAVITY_ACP_DIALECT, {
      HOME: home,
      GEMINI_API_KEY: 'agy-key-123',
    });
    assert.equal(keyEnv.env?.GEMINI_API_KEY, 'agy-key-123');

    // Per-model effort derivation from sessionModels variants
    const catalog = extractAcpCatalog({
      configOptions: [
        {
          type: 'select',
          id: 'model',
          name: 'Model',
          category: 'model',
          currentValue: 'gemini-3.1-pro',
          options: [
            { value: 'gemini-4-argon', name: 'Gemini 4 Argon' },
            { value: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' },
          ],
        },
        {
          type: 'select',
          id: 'thought_level',
          name: 'Thinking Level',
          category: 'thought_level',
          currentValue: 'low',
          options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
        },
      ],
      sessionModels: {
        currentModelId: 'gemini-3.1-pro-low',
        availableModels: [
          { modelId: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)' },
          { modelId: 'gemini-4-argon-medium', name: 'Gemini 4 Argon (Medium)' },
          { modelId: 'gemini-4-argon-low', name: 'Gemini 4 Argon (Low)' },
          { modelId: 'gemini-3.1-pro-high', name: 'Gemini 3.1 Pro (High)' },
          { modelId: 'gemini-3.1-pro-low', name: 'Gemini 3.1 Pro (Low)' },
        ],
      },
      initModels: [],
    });
    assert.deepEqual(catalog.models.find((m) => m.id === 'gemini-4-argon')?.efforts?.map((e) => e.id), ['low', 'medium', 'high']);
    assert.deepEqual(catalog.models.find((m) => m.id === 'gemini-3.1-pro')?.efforts?.map((e) => e.id), ['low', 'high']);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('OMP forwards provider keys, pins PI_CODING_AGENT_DIR, and flags empty catalogs as needs_sign_in', () => {
  const env = buildAcpChildEnvironment(undefined, OMP_ACP_DIALECT, {
    HOME: '/Users/example',
    GEMINI_API_KEY: 'gem-1',
    ANTHROPIC_API_KEY: 'ant-1',
  });
  assert.equal(env.env?.PI_NO_PTY, '1');
  assert.equal(env.env?.PI_CODING_AGENT_DIR, '/Users/example/.omp/agent');
  assert.equal(env.env?.GEMINI_API_KEY, 'gem-1');
  assert.equal(env.env?.ANTHROPIC_API_KEY, 'ant-1');
  assert.equal(OMP_ACP_DIALECT.emptyCatalogNeedsSignIn, true);
  assert.equal(OMP_ACP_DIALECT.resolveLaunchArgs, undefined);
});

test('Copilot supports both Free plan (Auto only) and Paid plan (entitled models + reasoning efforts)', async () => {
  assert.equal(COPILOT_CAPABILITIES.modelSelection, 'in_session');

  // Free plan payload: model_picker_enabled is false on individual models -> only Auto offered
  const freeModels = await fetchCopilotPlanModels(
    { COPILOT_GITHUB_TOKEN: 'tok-free', HOME: '/nonexistent' },
    async () => new Response(JSON.stringify({
      data: [
        { id: 'gpt-5.6-luna-free-auto', name: 'GPT-5.6 Luna', model_picker_enabled: false, capabilities: { type: 'chat', supports: { reasoning_effort: ['low', 'medium', 'high'] } } },
        { id: 'claude-opus-5.5', name: 'Claude Opus 5.5', model_picker_enabled: false, policy: { state: 'disabled' } },
      ],
    }), { status: 200 }),
  );
  assert.deepEqual(freeModels, [COPILOT_AUTO_MODEL]);

  // Paid plan payload: model_picker_enabled is true and policy enabled -> full model + effort selector
  const paidParsed = parseCopilotApiModelsPayload({
    data: [
      { id: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5', vendor: 'Anthropic', model_picker_enabled: true, policy: { state: 'enabled' }, supported_endpoints: ['/v1/messages'], capabilities: { type: 'chat', supports: { reasoning_effort: ['low', 'medium', 'high', 'xhigh', 'max'] } } },
      { id: 'gpt-4.1', name: 'GPT-4.1', model_picker_enabled: true, policy: { state: 'enabled' }, supported_endpoints: ['/chat/completions'], capabilities: { type: 'chat' } },
      { id: 'disabled-org-model', name: 'Blocked', model_picker_enabled: true, policy: { state: 'disabled' }, capabilities: { type: 'chat' } },
    ],
  });
  assert.deepEqual(paidParsed.map((m) => m.id), ['claude-sonnet-5.5', 'gpt-4.1']);
  assert.deepEqual(paidParsed[0]?.efforts?.map((e) => e.id), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(paidParsed[0]?.defaultEffort, 'medium');
  assert.equal(paidParsed[1]?.efforts, undefined);

  assert.deepEqual(
    COPILOT_ACP_DIALECT.resolveLaunchArgs?.({ baseArgs: ['--acp', '--stdio'], modelId: 'auto', effort: 'high' }),
    ['--acp', '--stdio'],
  );
  assert.deepEqual(
    COPILOT_ACP_DIALECT.resolveLaunchArgs?.({ baseArgs: ['--acp', '--stdio'], modelId: 'claude-sonnet-5.5', effort: 'high' }),
    ['--acp', '--stdio', '--model', 'claude-sonnet-5.5', '--reasoning-effort', 'high'],
  );
});

test('Kimi Code distinguishes highspeed vs standard model efforts, refreshes on switch, and maps 403 subscription errors', async () => {
  const enriched = KIMI_CODE_ACP_DIALECT.enrichModels?.([
    { id: 'kimi-code/k3.1-pro', displayName: 'K3.1 Pro', isDefault: true },
    { id: 'kimi-code/kimi-for-coding-highspeed', displayName: 'K2.7 Highspeed', isDefault: false },
  ]) ?? [];
  assert.deepEqual(enriched[0]?.efforts?.map((e) => e.id), ['low', 'high', 'max']);
  assert.deepEqual(enriched[1]?.efforts?.map((e) => e.id), ['on', 'max']);

  const setCalls: Array<{ configId: string; value: string }> = [];
  const applied = await applyAcpSessionPreferences({
    client: {
      setConfigOption: async ({ configId, value }) => {
        setCalls.push({ configId, value: String(value) });
        return {
          configOptions: [{
            type: 'select',
            id: 'thinking',
            name: 'Thinking',
            category: 'thought_level',
            currentValue: 'max',
            options: [{ value: 'on', name: 'Thinking On' }, { value: 'max', name: 'Thinking Max' }],
          }],
        };
      },
    },
    sessionId: 's1',
    displayName: 'Kimi Code',
    request: { modelId: 'kimi-code/kimi-for-coding-highspeed' },
    catalog: {
      models: enriched,
      selectedModelId: 'kimi-code/k3.1-pro',
      modelConfigId: 'model',
      thoughtConfigId: 'thinking',
      currentEffort: 'max',
      planModeTarget: null,
    },
  });
  assert.deepEqual(applied.refreshedEfforts?.map((e) => e.id), ['on', 'max']);

  // Unsupported effort ("low" on highspeed) is safely ignored instead of throwing pre-turn
  const afterUnsupported = await applyAcpTurnEffort({
    client: { setConfigOption: async () => { throw new Error('must not call'); } },
    sessionId: 's1',
    thoughtConfigId: 'thinking',
    currentEffort: 'max',
    requestedEffort: 'low',
    allowedEfforts: applied.refreshedEfforts,
  });
  assert.equal(afterUnsupported, 'max');

  const subErr = toAcpAdapterError(
    { code: -32000, message: 'Authentication required: 403 Your current subscription does not have access to Kimi Code right now.' },
    'Kimi Code',
    'fallback',
  );
  assert.equal(subErr.code, 'needs_sign_in');
  assert.match(subErr.message, /subscription.*Kimi Code|Kimi Code.*subscription/i);
});

test('Hermes attaches per-model reasoning efforts and writes isolated HERMES_CONFIG_PATH overlays', () => {
  const models = enrichHermesModelsWithEfforts([
    { id: 'openai-api:gpt-6.1-sol', displayName: 'GPT-6.1 Sol', isDefault: true },
    { id: 'openai-api:gpt-6-sol', displayName: 'GPT-6 Sol', isDefault: false },
    { id: 'openai-api:gpt-4o', displayName: 'GPT-4o', isDefault: false },
  ]);
  assert.deepEqual(models[0]?.efforts?.map((e) => e.id), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(models[1]?.efforts?.map((e) => e.id), ['none', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(models[2]?.efforts, undefined);

  const patched = applyEffortToHermesYaml('model:\n  default: gpt-6-sol\nagent:\n  max_turns: 100\n', 'xhigh');
  assert.match(patched, /reasoning_effort: xhigh/);

  const home = mkdtempSync(join(tmpdir(), 'hermes-home-'));
  try {
    mkdirSync(join(home, '.hermes'), { recursive: true });
    const realConfig = join(home, '.hermes', 'config.yaml');
    writeFileSync(realConfig, 'agent:\n  max_turns: 50\n');
    const overlay = createHermesSessionConfigOverlay({ HOME: home }, 'high');
    assert.notEqual(overlay.configPath, realConfig);
    assert.match(readFileSync(overlay.configPath, 'utf8'), /reasoning_effort: high/);
    assert.equal(readFileSync(realConfig, 'utf8'), 'agent:\n  max_turns: 50\n');
    overlay.cleanup();
    assert.equal(existsSync(overlay.configPath), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Cursor auth helper and Muse Code pack wire launch args and mid-turn crash settles V2 turns', async () => {
  assert.deepEqual(MUSE_CODE_ACP_COMMAND, ['acp', '--trust-workspace']);
  assert.deepEqual(
    MUSE_CODE_ACP_DIALECT.resolveLaunchArgs?.({ baseArgs: MUSE_CODE_ACP_COMMAND, modelId: 'muse-spark-1.3', effort: 'xhigh' }),
    ['acp', '--trust-workspace', '--model', 'muse-spark-1.3', '-c', 'reasoning_effort="xhigh"'],
  );
  assert.equal(resolveCursorChildEnv({ CURSOR_API_KEY: 'cur-k' }).CURSOR_API_KEY, 'cur-k');
  assert.equal(CURSOR_ACP_DIALECT.selectAuthMethod?.([{ id: 'cursor_login', name: 'Login' }], {}), undefined);
  assert.equal(
    CURSOR_ACP_DIALECT.selectAuthMethod?.([{ id: 'cursor_login', name: 'Login' }], { CURSOR_AUTH_TOKEN: 'tok' }),
    'cursor_login',
  );

  // Verify unexpected process close mid-turn emits durable turn:failed in V2
  const durableEvents: string[] = [];
  let callbacks!: { onClosed: () => void };
  let releasePrompt!: () => void;
  const muse = new MuseCodeAdapter({
    emit: () => undefined,
    emitV2: {
      emitDurable: async (_sid, ev) => {
        if (ev.event.kind === 'turn') durableEvents.push(`turn:${ev.event.status}`);
        if (ev.event.kind === 'error') durableEvents.push(`error:${ev.event.failure.code}`);
      },
      emitCoalesced: () => undefined,
      tryEmitTransient: () => true,
    },
    detectFn: async () => ({ installed: true, version: '1.4.18', configPath: '/tmp/m', configPresent: true }),
    connectionFactory: async (_req, cb) => {
      callbacks = cb;
      return {
        client: {
          newSession: async () => ({ sessionId: 'muse-s1', configOptions: [] } as acp.NewSessionResponse),
          resumeSession: async () => ({}),
          prompt: () => new Promise<acp.PromptResponse>((_resolve, reject) => {
            releasePrompt = () => reject(new Error('stream closed'));
          }),
          cancel: async () => undefined,
          close: () => undefined,
        },
        close: async () => undefined,
      };
    },
  });

  const ready = await muse.create({
    bindingGeneration: 1,
    sessionId: 'muse-c1',
    threadId: 't1',
    worktreePath: '/tmp/wt',
    transcriptProtocol: 'v2',
  });
  muse.bound(ready.session);
  await muse.send(ready.session, 'Build feature', { execTurnId: 'exec-t1' });
  assert.deepEqual(durableEvents, ['turn:started']);

  // Simulate child process crashing before prompt rejects
  callbacks.onClosed();
  releasePrompt();
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(durableEvents.includes('turn:failed'), `expected turn:failed in ${JSON.stringify(durableEvents)}`);
});
