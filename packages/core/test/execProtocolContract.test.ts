import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { CORE_EVENT_MANIFEST } from '../src/exec-protocol/event-manifest.generated.js';
import { CORE_OPERATION_MANIFEST } from '../src/exec-protocol/operation-manifest.generated.js';
// @ts-expect-error untyped repo build script (.mjs)
import { verifyExecProtocolContract } from '../../../scripts/protocol/check-execd-protocol-contract.mjs';

const commandInventoryUrl = new URL('../src/exec-protocol/command-inventory.generated.json', import.meta.url);
const eventInventoryUrl = new URL('../src/exec-protocol/event-inventory.generated.json', import.meta.url);
const schemaUrl = new URL('../src/exec-protocol/protocol.schema.json', import.meta.url);
const operationsContractUrl = new URL('../src/exec-protocol/operations.contract.json', import.meta.url);
const generatedTsUrl = new URL('../src/exec-protocol/protocol.generated.ts', import.meta.url);
const generatedRustVersionUrl = new URL(
  '../../../apps/desktop/src-tauri/crates/exec-protocol/src/protocol_version.generated.rs',
  import.meta.url,
);

test('the derived command inventory matches the authored operations contract', async () => {
  const inventory = JSON.parse(await readFile(commandInventoryUrl, 'utf8')) as {
    command_count: number;
    core_command_count: number;
    shell_command_count: number;
    commands: Array<{
      name: string;
      scope: 'core' | 'shell';
      lane: 'unary' | 'stream' | 'shell';
      area: string;
    }>;
  };

  assert.equal(inventory.command_count, 349);
  assert.equal(inventory.core_command_count, 208);
  assert.equal(inventory.shell_command_count, 141);
  assert.equal(new Set(inventory.commands.map((command) => command.name)).size, inventory.command_count);
  assert.equal(inventory.commands.filter((command) => command.scope === 'core').length, 208);
  assert.deepEqual(inventory.commands.find((command) => command.name === 'authorize_studio_worktree'), {
    name: 'authorize_studio_worktree', scope: 'core', lane: 'unary', area: 'filesystem',
  });
  for (const name of ['authorize_studio_mcp', 'authorize_studio_worktrees']) {
    assert.deepEqual(inventory.commands.find((command) => command.name === name), {
      name, scope: 'core', lane: 'unary', area: 'filesystem',
    });
  }
  assert.deepEqual(inventory.commands.find((command) => command.name === 'memory_conflict_resolve'), {
    name: 'memory_conflict_resolve', scope: 'core', lane: 'unary', area: 'memory',
  });
  const studio = inventory.commands.filter((command) => command.area === 'studio');
  assert.equal(studio.length, 37);
  assert.ok(studio.every((command) => command.scope === 'shell' && command.lane === 'shell'));
  for (const name of [
    'studio_project_create', 'studio_project_open', 'studio_file_operation_cancel', 'studio_font_bytes',
    'studio_popout_open', 'studio_popout_request_return', 'studio_popout_return',
  ]) {
    assert.ok(studio.some((command) => command.name === name), `${name} requires native shell ownership`);
  }
  assert.equal(inventory.commands.filter((command) => command.lane === 'stream').length, 23);
  assert.equal(inventory.commands.filter((command) => command.area === 'harness').length, 38);
  assert.deepEqual(inventory.commands.find((command) => command.name === 'document_harness_session_respond'), {
    name: 'document_harness_session_respond', scope: 'core', lane: 'stream', area: 'harness',
  });
  assert.deepEqual(
    new Set(CORE_OPERATION_MANIFEST.map((operation) => operation.name)),
    new Set(inventory.commands.filter((command) => command.scope === 'core').map((command) => command.name)),
  );
});

test('the derived event inventory matches the authored events contract and preserves delivery segregation', async () => {
  const inventory = JSON.parse(await readFile(eventInventoryUrl, 'utf8')) as {
    protocol_event_count: number;
    events: Array<{ event: string; delivery: string; scope: string }>;
  };

  assert.equal(inventory.protocol_event_count, 13);
  assert.equal(inventory.events.length, 13);
  assert.deepEqual(
    new Set(inventory.events.map((event) => event.event)),
    new Set(CORE_EVENT_MANIFEST.map((event) => event.event)),
  );
  assert.equal(new Set(CORE_EVENT_MANIFEST.map((event) => event.event)).size, CORE_EVENT_MANIFEST.length);
  assert.deepEqual(
    new Set(CORE_EVENT_MANIFEST.map((event) => event.event)),
    new Set([
      'exec://loop-run-changed',
      'exec://loops-changed',
      'exec://notifications-changed',
      'exec://orchestration-changed',
      'harness:event',
      'harness:persistence-failure',
      'harness:resynchronise',
      'harness:storage-health',
      'operation:progress',
      'operation:terminal',
      'pty-data',
      'pty-exit',
      'terminal-agents-changed',
    ]),
  );
  assert.ok(CORE_EVENT_MANIFEST.some((event) => event.delivery === 'owner-stream' && event.scope === 'owner'));
  assert.ok(CORE_EVENT_MANIFEST.some((event) => event.delivery === 'durable-state'));
  assert.ok(CORE_EVENT_MANIFEST.some((event) => event.delivery === 'lossy-telemetry'));
});

test('execd generated bindings have one schema identity and reject a mismatch', async () => {
  const [schemaText, generatedTs, generatedRustVersion, operationsContractText] = await Promise.all([
    readFile(schemaUrl, 'utf8'),
    readFile(generatedTsUrl, 'utf8'),
    readFile(generatedRustVersionUrl, 'utf8'),
    readFile(operationsContractUrl, 'utf8'),
  ]);
  const schema = JSON.parse(schemaText);
  const operationsContract = JSON.parse(operationsContractText);
  verifyExecProtocolContract({ schema, generatedTs, generatedRustVersion, operationsContract });
  assert.equal(schema.definitions.StreamEvent.properties.sequence.type, 'string');
  assert.equal(schema.definitions.StreamEvent.properties.name.$ref, '#/definitions/CoreEventName');
  assert.ok(schema.definitions.StreamSnapshot, 'durable state requires a snapshot frame');
  assert.ok(schema.definitions.StreamSubscribed.properties.snapshot_required);

  const expectedUnaryNames = operationsContract.operations
    .filter((op: { scope: string; lane: string }) => op.scope === 'core' && op.lane === 'unary')
    .map((op: { name: string }) => op.name);
  const schemaUnaryNames = schema.definitions.UnaryOperationName.enum;
  assert.equal(new Set(schemaUnaryNames).size, schemaUnaryNames.length, 'UnaryOperationName enum must contain no duplicates');
  assert.deepEqual(
    new Set(schemaUnaryNames),
    new Set(expectedUnaryNames),
    'every unary operation in operations.contract.json must appear once in schema UnaryOperationName, and no extra schema operation may exist',
  );
  assert.equal(schema.definitions.StreamOperationName.enum.length, 23);
  const missingIdempotencyKey = structuredClone(schema);
  delete missingIdempotencyKey.definitions.UnaryRequest.properties.idempotency_key;
  assert.throws(
    () => verifyExecProtocolContract({
      schema: missingIdempotencyKey,
      generatedTs,
      generatedRustVersion,
    }),
    /Lane A request requires idempotency_key/u,
  );
  assert.throws(
    () => verifyExecProtocolContract({
      schema,
      generatedTs,
      generatedRustVersion: generatedRustVersion.replace('EXEC_PROTOCOL_VERSION', 'MISMATCHED_VERSION'),
    }),
    /generated Rust version must match the schema/u,
  );
});

test('the generated protocol keeps file control envelopes outside socket lanes', async () => {
  const schema = JSON.parse(await readFile(schemaUrl, 'utf8')) as {
    properties: Record<string, unknown>;
    definitions: Record<string, {
      properties?: Record<string, { const?: string | boolean; type?: string }>;
      required?: string[];
    }>;
  };
  const request = schema.definitions.FileControlRequest;
  const replySuccess = schema.definitions.FileControlReplySuccess;
  const replyFailure = schema.definitions.FileControlReplyFailure;

  assert.ok(schema.properties.file_control_plane);
  assert.deepEqual(request.required, [
    'schema', 'id', 'run', 'worker', 'generation', 'op', 'args', 'createdAt', 'nonce', 'sig',
  ]);
  assert.equal(request.properties?.schema?.const, 'exec.request/1');
  assert.equal(replySuccess.properties?.schema?.const, 'exec.reply/1');
  assert.equal(replySuccess.properties?.ok?.const, true);
  assert.equal(replyFailure.properties?.ok?.const, false);
  assert.equal(schema.definitions.FileControlWorkerStatus.properties?.workerId?.type, 'string');
});
