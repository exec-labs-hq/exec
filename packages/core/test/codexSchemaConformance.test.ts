/**
 * Does the installed Codex still speak the protocol this adapter assumes?
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T4).
 * Technical PRD: *"generates TypeScript schemas from the installed supported
 * Codex version during test/upgrade workflows and pins adapter compatibility by
 * version range. It does not hard-code unverified private method names."*
 *
 * Codex publishes its own contract:
 *
 * ```sh
 * codex app-server generate-json-schema --out <dir>
 * ```
 *
 * This test re-derives every name in `packs/codex/protocol.ts` from that output.
 * A vendor rename therefore fails a test on the machine that upgraded Codex,
 * rather than failing a user mid-task with an unknown-method error.
 *
 * It **skips** when Codex is not installed, because a developer without the
 * vendor CLI has an environment gap, not a regression. CI that must enforce this
 * should install Codex; the adapter's behavior is covered without it by
 * `codexPack.test.ts`, which replays recorded bytes.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  CODEX_APPROVAL,
  CODEX_DECISION,
  CODEX_EVENT,
  CODEX_ITEM_TYPE,
  CODEX_METHOD,
  CODEX_MINIMUM_VERSION,
  CODEX_NOTIFY,
} from '../src/harness-host/packs/codex/protocol.js';
import { isAtLeast, parseVersion } from '../src/harness-host/packs/codex/settings.js';

interface SchemaNode {
  oneOf?: SchemaNode[];
  anyOf?: SchemaNode[];
  properties?: Record<string, { const?: string; enum?: string[]; $ref?: string }>;
  definitions?: Record<string, SchemaNode>;
  required?: string[];
}

function codexAvailable(): boolean {
  const probe = spawnSync('codex', ['--version'], { encoding: 'utf8', timeout: 10_000 });
  return probe.status === 0;
}

/** Generate the vendor schema once and reuse it across the assertions below. */
function generateSchema(): { dir: string; version: string } | null {
  if (!codexAvailable()) return null;
  const version = parseVersion(execFileSync('codex', ['--version'], { encoding: 'utf8' })) ?? '0.0.0';
  const dir = mkdtempSync(join(tmpdir(), 'exec-codex-schema-'));
  try {
    execFileSync('codex', ['app-server', 'generate-json-schema', '--out', dir], {
      encoding: 'utf8',
      timeout: 60_000,
    });
  } catch {
    rmSync(dir, { recursive: true, force: true });
    return null;
  }
  return { dir, version };
}

const schema = generateSchema();

function skip(reason: string): void {
  process.stderr.write(`[codex conformance] skipped: ${reason}\n`);
}

/** Every `method` literal reachable anywhere in a schema document. */
function methodLiterals(document: SchemaNode): Set<string> {
  const found = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    const method = (record.properties as Record<string, { const?: string; enum?: string[] }> | undefined)
      ?.method;
    if (method?.const) found.add(method.const);
    for (const value of method?.enum ?? []) found.add(value);
    Object.values(record).forEach(walk);
  };
  walk(document);
  return found;
}

function read(...parts: string[]): SchemaNode {
  return JSON.parse(readFileSync(join(schema!.dir, ...parts), 'utf8')) as SchemaNode;
}

test('the installed Codex is at or above the version this adapter is pinned to', () => {
  if (!schema) {
    skip('codex is not installed');
    return;
  }
  assert.ok(
    isAtLeast(schema.version, CODEX_MINIMUM_VERSION),
    `installed Codex ${schema.version} is below the pinned minimum ${CODEX_MINIMUM_VERSION}; ` +
      'either update Codex or re-verify the adapter and raise CODEX_MINIMUM_VERSION',
  );
});

test('every client method the adapter calls exists in the vendor schema', () => {
  if (!schema) {
    skip('codex is not installed');
    return;
  }
  const advertised = methodLiterals(read('ClientRequest.json'));

  for (const [name, method] of Object.entries(CODEX_METHOD)) {
    assert.ok(
      advertised.has(method),
      `CODEX_METHOD.${name} = "${method}" is not advertised by codex ${schema.version}`,
    );
  }
});

test('the initialized notification the adapter sends exists in the vendor schema', () => {
  if (!schema) {
    skip('codex is not installed');
    return;
  }
  const advertised = methodLiterals(read('ClientNotification.json'));

  assert.ok(advertised.has(CODEX_NOTIFY.initialized));
});

test('every server notification the adapter maps exists in the vendor schema', () => {
  if (!schema) {
    skip('codex is not installed');
    return;
  }
  const advertised = methodLiterals(read('ServerNotification.json'));

  for (const [name, method] of Object.entries(CODEX_EVENT)) {
    assert.ok(
      advertised.has(method),
      `CODEX_EVENT.${name} = "${method}" is not advertised by codex ${schema.version}`,
    );
  }
});

/**
 * Approvals are the highest-consequence path: an unanswered one blocks the agent
 * forever, and a renamed one would be silently declined as unsupported.
 */
test('every approval request the adapter answers exists in the vendor schema', () => {
  if (!schema) {
    skip('codex is not installed');
    return;
  }
  const advertised = methodLiterals(read('ServerRequest.json'));

  for (const [name, method] of Object.entries(CODEX_APPROVAL)) {
    assert.ok(
      advertised.has(method),
      `CODEX_APPROVAL.${name} = "${method}" is not advertised by codex ${schema.version}`,
    );
  }
});

test('the approval decisions the adapter sends are still accepted values', () => {
  if (!schema) {
    skip('codex is not installed');
    return;
  }
  for (const file of [
    'CommandExecutionRequestApprovalResponse.json',
    'FileChangeRequestApprovalResponse.json',
  ]) {
    const document = read(file);
    const decisions = new Set<string>();
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (!node || typeof node !== 'object') return;
      const record = node as Record<string, unknown>;
      for (const value of (record.enum as string[] | undefined) ?? []) decisions.add(value);
      Object.values(record).forEach(walk);
    };
    walk(document);

    // Both denials matter: `decline` for a user refusal, `cancel` for teardown.
    // An earlier draft of the adapter sent a non-existent "reject" here, and this
    // assertion is what caught it.
    assert.ok(decisions.has(CODEX_DECISION.accept), `${file} no longer accepts "accept"`);
    assert.ok(decisions.has(CODEX_DECISION.decline), `${file} no longer accepts "decline"`);
    assert.ok(decisions.has(CODEX_DECISION.cancel), `${file} no longer accepts "cancel"`);
  }
});

test('every thread item type the adapter maps exists in the vendor schema', () => {
  if (!schema) {
    skip('codex is not installed');
    return;
  }
  const document = read('v2', 'ItemCompletedNotification.json');
  const item = document.definitions?.ThreadItem;
  assert.ok(item, 'the vendor schema no longer defines ThreadItem');

  const types = new Set<string>();
  for (const variant of item.oneOf ?? item.anyOf ?? []) {
    const type = variant.properties?.type;
    if (type?.const) types.add(type.const);
    for (const value of type?.enum ?? []) types.add(value);
  }

  for (const [name, value] of Object.entries(CODEX_ITEM_TYPE)) {
    assert.ok(
      types.has(value),
      `CODEX_ITEM_TYPE.${name} = "${value}" is not a ThreadItem type in codex ${schema.version}`,
    );
  }
});

/**
 * The fields the adapter dereferences on the request path. A rename here is not
 * caught by the recorded-bytes tests, because those replay the old shape.
 */
test('the request parameters the adapter sends are still required or optional as assumed', () => {
  if (!schema) {
    skip('codex is not installed');
    return;
  }
  const turnStart = read('v2', 'TurnStartParams.json');
  assert.ok(turnStart.properties?.threadId, 'turn/start no longer takes threadId');
  assert.ok(turnStart.properties?.input, 'turn/start no longer takes input');
  assert.ok(
    (turnStart.required ?? []).includes('threadId') && (turnStart.required ?? []).includes('input'),
    'turn/start required parameters changed',
  );

  const interrupt = read('v2', 'TurnInterruptParams.json');
  assert.deepEqual(
    [...(interrupt.required ?? [])].sort(),
    ['threadId', 'turnId'],
    'turn/interrupt parameters changed',
  );

  const threadStart = read('v2', 'ThreadStartParams.json');
  assert.ok(threadStart.properties?.cwd, 'thread/start no longer takes cwd');
  assert.ok(threadStart.properties?.model, 'thread/start no longer takes model');
  assert.ok(
    threadStart.properties?.developerInstructions,
    'thread/start no longer accepts Exec managed-delegation instructions',
  );

  const threadResume = read('v2', 'ThreadResumeParams.json');
  assert.ok(
    (threadResume.required ?? []).includes('threadId'),
    'thread/resume no longer requires threadId',
  );
  assert.ok(
    threadResume.properties?.developerInstructions,
    'thread/resume no longer accepts Exec managed-delegation instructions',
  );
});

test('the response fields the adapter reads still exist', () => {
  if (!schema) {
    skip('codex is not installed');
    return;
  }
  const threadStart = read('v2', 'ThreadStartResponse.json');
  assert.ok(threadStart.properties?.thread, 'thread/start no longer returns thread');
  assert.ok(threadStart.properties?.model, 'thread/start no longer returns model');
  assert.ok(
    threadStart.definitions?.Thread?.properties?.id,
    'Thread no longer has an id',
  );

  const turnStart = read('v2', 'TurnStartResponse.json');
  assert.ok(turnStart.properties?.turn, 'turn/start no longer returns turn');
  assert.ok(turnStart.definitions?.Turn?.properties?.id, 'Turn no longer has an id');
  assert.ok(turnStart.definitions?.Turn?.properties?.status, 'Turn no longer has a status');

  const modelList = read('v2', 'ModelListResponse.json');
  assert.ok(modelList.properties?.data, 'model/list no longer returns data');
  for (const field of [
    'id',
    'displayName',
    'isDefault',
    'hidden',
    // The effort ladder Exec shows is this list, in this order. Inferring it
    // from a model name is what this replaced, so losing the field must fail
    // here rather than silently truncating a model's rungs in the composer.
    'supportedReasoningEfforts',
    'defaultReasoningEffort',
  ]) {
    assert.ok(
      modelList.definitions?.Model?.properties?.[field],
      `Model no longer has ${field}`,
    );
  }
  assert.ok(
    modelList.definitions?.ReasoningEffortOption?.properties?.reasoningEffort,
    'ReasoningEffortOption no longer carries reasoningEffort',
  );
  // Deliberately checked as an open string rather than an enum: the vendor
  // documents it as "a non-empty reasoning effort value advertised by the
  // model", and the catalog already ranges from four rungs to six.
  assert.equal(
    (modelList.definitions?.ReasoningEffort as { type?: string } | undefined)?.type,
    'string',
    'ReasoningEffort is no longer an open vendor string',
  );
});

test('the turn parameter that carries the chosen effort still exists', () => {
  if (!schema) {
    skip('codex is not installed');
    return;
  }
  const turnStart = read('v2', 'TurnStartParams.json');
  assert.ok(
    turnStart.properties?.effort,
    'turn/start no longer accepts effort, so the effort control would be inert',
  );
});

test('the notification payload fields the adapter reads still exist', () => {
  if (!schema) {
    skip('codex is not installed');
    return;
  }
  const delta = read('v2', 'AgentMessageDeltaNotification.json');
  assert.deepEqual(
    [...(delta.required ?? [])].sort(),
    ['delta', 'itemId', 'threadId', 'turnId'],
    'item/agentMessage/delta payload changed',
  );

  for (const file of ['ItemStartedNotification.json', 'ItemCompletedNotification.json']) {
    const document = read('v2', file);
    for (const field of ['item', 'threadId', 'turnId']) {
      assert.ok((document.required ?? []).includes(field), `${file} no longer requires ${field}`);
    }
  }

  for (const file of ['TurnStartedNotification.json', 'TurnCompletedNotification.json']) {
    const document = read('v2', file);
    assert.ok((document.required ?? []).includes('turn'), `${file} no longer requires turn`);
  }

  const tokenUsage = read('v2', 'ThreadTokenUsageUpdatedNotification.json');
  assert.deepEqual(
    [...(tokenUsage.required ?? [])].sort(),
    ['threadId', 'tokenUsage', 'turnId'],
    'thread/tokenUsage/updated payload changed',
  );
  const threadUsage = tokenUsage.definitions?.ThreadTokenUsage;
  assert.ok((threadUsage?.required ?? []).includes('total'), 'ThreadTokenUsage no longer has total');
  const breakdown = tokenUsage.definitions?.TokenUsageBreakdown;
  for (const field of [
    'inputTokens',
    'cachedInputTokens',
    'cacheWriteInputTokens',
    'outputTokens',
    'reasoningOutputTokens',
    'totalTokens',
  ]) {
    assert.ok(breakdown?.properties?.[field], `TokenUsageBreakdown no longer has ${field}`);
  }
});

test('the recorded fixtures still parse as the shapes the adapter reads', () => {
  // Runs with or without Codex installed: the fixtures are checked into the repo.
  const golden = join(import.meta.dirname, 'golden/codex');
  for (const name of ['handshake.ndjson', 'turn.ndjson']) {
    const path = join(golden, name);
    assert.ok(existsSync(path), `${name} fixture is missing`);
    const lines = readFileSync(path, 'utf8').trim().split('\n');
    assert.ok(lines.length > 0);
    for (const line of lines) {
      const frame = JSON.parse(line) as Record<string, unknown>;
      const isReply = frame.id !== undefined && frame.result !== undefined;
      const isNotification = typeof frame.method === 'string';
      assert.ok(isReply || isNotification, `unusable fixture line in ${name}`);
    }
  }
});

/** A fixture that carried a secret or a machine path would leak on every share. */
test('the recorded fixtures contain no credential or machine-specific path', () => {
  const golden = join(import.meta.dirname, 'golden/codex');
  for (const name of ['handshake.ndjson', 'turn.ndjson']) {
    const contents = readFileSync(join(golden, name), 'utf8');
    assert.doesNotMatch(contents, /sk-[A-Za-z0-9]/, `${name} may contain an API key`);
    assert.doesNotMatch(contents, /\/Users\/(?!example)/, `${name} contains a real home path`);
    assert.doesNotMatch(contents, /installationId/, `${name} contains a device identifier`);
  }
});

process.on('exit', () => {
  if (schema) rmSync(schema.dir, { recursive: true, force: true });
});
