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

interface Command {
  name: string;
  scope: 'core' | 'shell';
  lane: 'unary' | 'stream' | 'shell';
  area: string;
}

test('the derived command inventory matches the authored operations contract', async () => {
  const [inventoryText, contractText] = await Promise.all([
    readFile(commandInventoryUrl, 'utf8'),
    readFile(operationsContractUrl, 'utf8'),
  ]);
  const inventory = JSON.parse(inventoryText) as {
    command_count: number;
    core_command_count: number;
    shell_command_count: number;
    commands: Command[];
  };
  const { operations } = JSON.parse(contractText) as { operations: Command[] };
  const byName = (a: Command, b: Command): number => a.name.localeCompare(b.name);
  const expected = operations.map(({ name, scope, lane, area }) => ({ name, scope, lane, area }));
  const coreCount = expected.filter((command) => command.scope === 'core').length;
  assert.equal(inventory.command_count, expected.length);
  assert.equal(inventory.core_command_count, coreCount);
  assert.equal(inventory.shell_command_count, expected.length - coreCount);
  assert.equal(new Set(expected.map((command) => command.name)).size, expected.length);
  assert.deepEqual([...inventory.commands].sort(byName), expected.sort(byName));
  assert.deepEqual(inventory.commands.find((command) => command.name === 'harness_install_agent'), {
    name: 'harness_install_agent', scope: 'core', lane: 'unary', area: 'harness',
  });
  for (const name of [
    'harness_personal_bot_create', 'harness_personal_destination_page', 'harness_personal_identity_get',
    'harness_personal_engine_update', 'harness_personal_identity_update',
  ]) {
    assert.deepEqual(inventory.commands.find((command) => command.name === name), {
      name, scope: 'core', lane: 'unary', area: 'harness',
    });
  }
  for (const name of ['orchestration_messages_list', 'orchestration_send', 'orchestration_children_page',
    'orchestration_save_adhoc_as_role', 'orchestration_raise_run_budget',
    'orchestration_thread_sessions', 'orchestration_thread_session_seen',
    'orchestration_get_swarm', 'orchestration_set_swarm']) {
    assert.equal(inventory.commands.find((command) => command.name === name)?.scope, 'core', name);
  }
  for (const name of ['user_mcp_server_list', 'user_mcp_server_upsert', 'user_mcp_server_remove', 'user_mcp_server_reset']) {
    assert.deepEqual(inventory.commands.find((command) => command.name === name),
      { name, scope: 'core', lane: 'unary', area: 'user_mcp_servers' });
  }
  assert.equal(inventory.commands.find((command) => command.name === 'pick_attachments')?.scope, 'shell');
  assert.deepEqual(inventory.commands.find((command) => command.name === 'personal_browser_pages'), {
    name: 'personal_browser_pages', scope: 'core', lane: 'unary', area: 'filesystem',
  });
  for (const name of ['browser_task_list', 'browser_task_open']) {
    assert.deepEqual(inventory.commands.find((command) => command.name === name), {
      name, scope: 'shell', lane: 'shell', area: 'browser',
    });
  }
  assert.deepEqual(inventory.commands.find((command) => command.name === 'authorize_studio_worktree'), {
    name: 'authorize_studio_worktree', scope: 'core', lane: 'unary', area: 'filesystem',
  });
  for (const name of ['authorize_studio_mcp', 'authorize_studio_worktrees', 'authorize_mcp_tool', 'retain_mcp_work', 'finish_mcp_work']) {
    assert.deepEqual(inventory.commands.find((command) => command.name === name), {
      name, scope: 'core', lane: 'unary', area: 'filesystem',
    });
  }
  for (const name of ['mcp_client_list', 'mcp_client_create', 'mcp_client_revoke', 'mcp_client_config']) {
    assert.deepEqual(inventory.commands.find((command) => command.name === name), {
      name, scope: 'core', lane: 'unary', area: 'mcp_clients',
    });
  }
  assert.deepEqual(inventory.commands.find((command) => command.name === 'memory_conflict_resolve'), {
    name: 'memory_conflict_resolve', scope: 'core', lane: 'unary', area: 'memory',
  });
  const studio = inventory.commands.filter((command) => command.area === 'studio');
  // 37 canvas commands plus 24 Editor/media/audio/export/motion-import/motion3d/package shell commands.
  assert.equal(studio.length, 61);
  for (const name of [
    'studio_media_import', 'studio_media_lease', 'studio_media_derive_status', 'studio_timeline_edit',
    'studio_generate_audio', 'studio_generated_audio_list', 'studio_generated_audio_import',
    'studio_generation_chips', 'studio_media_models', 'studio_media_default', 'studio_media_default_set',
    'studio_media_transcribe', 'studio_export_estimate', 'studio_export_start', 'studio_export_status',
    'studio_export_cancel', 'studio_export_reveal', 'studio_scene_still', 'studio_motion_import',
    'studio_motion_import_inspect', 'studio_motion3d_presets', 'studio_motion3d_create_preset',
    'studio_motion3d_patch', 'studio_motion3d_import_glb', 'studio_video_package',
  ]) {
    assert.ok(studio.some((command) => command.name === name), `${name} is a shell-owned studio command`);
  }
  assert.ok(studio.every((command) => command.scope === 'shell' && command.lane === 'shell'));
  for (const name of [
    'studio_project_create', 'studio_project_open', 'studio_file_operation_cancel', 'studio_font_bytes',
    'studio_popout_open', 'studio_popout_request_return', 'studio_popout_return',
  ]) {
    assert.ok(studio.some((command) => command.name === name), `${name} requires native shell ownership`);
  }
  assert.equal(inventory.commands.filter((command) => command.lane === 'stream').length, 25);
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

  assert.equal(inventory.protocol_event_count, 15);
  assert.equal(inventory.events.length, 15);
  assert.deepEqual(
    new Set(inventory.events.map((event) => event.event)),
    new Set(CORE_EVENT_MANIFEST.map((event) => event.event)),
  );
  assert.ok(inventory.events.some((event) => event.event === 'exec://orchestration-message'));
  assert.equal(new Set(CORE_EVENT_MANIFEST.map((event) => event.event)).size, CORE_EVENT_MANIFEST.length);
  assert.deepEqual(
    new Set(CORE_EVENT_MANIFEST.map((event) => event.event)),
    new Set([
      'exec://loop-run-changed',
      'exec://loops-changed',
      'exec://notifications-changed',
      'exec://orchestration-changed',
      'exec://orchestration-message',
      'harness:event',
      'harness:persistence-failure',
      'harness:resynchronise',
      'harness:storage-health',
      'operation:progress',
      'operation:terminal',
      'pty-data',
      'pty-exit',
      'pty-sync',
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
  assert.equal(schema.definitions.StreamOperationName.enum.length, 25);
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
