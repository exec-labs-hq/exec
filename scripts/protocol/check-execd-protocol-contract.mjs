/**
 * Verify that the execd schema, generated TypeScript, and generated Rust
 * version marker describe one contract. This is intentionally independent of
 * a Rust build so a stale checked-in artifact fails quickly in the TS job.
 */

import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const schemaPath = join(repoRoot, 'packages/core/src/exec-protocol/protocol.schema.json');
const generatedTsPath = join(repoRoot, 'packages/core/src/exec-protocol/protocol.generated.ts');
const generatedRustVersionPath = join(
  repoRoot,
  'apps/desktop/src-tauri/crates/exec-protocol/src/protocol_version.generated.rs',
);
const daemonDispatchPath = join(
  repoRoot,
  'apps/desktop/src-tauri/crates/exec-daemon/src/dispatch',
);
const operationsContractPath = join(
  repoRoot,
  'packages/core/src/exec-protocol/operations.contract.json',
);
const intentionalNestedCamelCaseInputs = new Set([
  'loops/support.rs:LoopDefinitionInput',
  'notifications.rs:OpenCondition',
]);

async function rustFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const children = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? rustFiles(path) : entry.name.endsWith('.rs') ? [path] : [];
  }));
  return children.flat();
}

export async function verifyDaemonRequestCasing() {
  const files = await rustFiles(daemonDispatchPath);
  const inputPattern = /#\[derive\((?<derives>[^\]]*\bDeserialize\b[^\]]*)\)\]\s*#\[serde\((?<attributes>[^)]*)\)\]\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+(?<name>\w+)/gu;
  const violations = [];

  for (const path of files) {
    const source = await readFile(path, 'utf8');
    for (const match of source.matchAll(inputPattern)) {
      const relative = path.slice(daemonDispatchPath.length + 1);
      const identity = `${relative}:${match.groups.name}`;
      if (intentionalNestedCamelCaseInputs.has(identity)) continue;
      const attributes = match.groups.attributes;
      if (!attributes.includes('rename_all = "snake_case"') || !attributes.includes('deny_unknown_fields')) {
        violations.push(identity);
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    'every direct daemon request decoder must use strict snake_case fields',
  );
}

export function verifyExecProtocolContract({ schema, generatedTs, generatedRustVersion, operationsContract }) {
  const hash = schema['x-protocol-hash'];
  const version = schema['x-protocol-version'];
  assert.match(hash, /^[a-f0-9]{64}$/u, 'schema must carry its SHA-256 hash');
  assert.ok(Number.isInteger(version), 'schema must carry an integer protocol version');
  assert.match(
    generatedTs,
    new RegExp(`Schema SHA-256: ${hash.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`, 'u'),
    'generated TypeScript must identify this schema',
  );
  assert.match(
    generatedTs,
    new RegExp(`EXEC_PROTOCOL_VERSION = ${version} as const`, 'u'),
    'generated TypeScript version must match the schema',
  );
  assert.match(
    generatedRustVersion,
    new RegExp(`Schema SHA-256: ${hash.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`, 'u'),
    'generated Rust version marker must identify this schema',
  );
  assert.match(
    generatedRustVersion,
    new RegExp(`EXEC_PROTOCOL_VERSION: u32 = ${version};`, 'u'),
    'generated Rust version must match the schema',
  );

  assert.ok(schema.definitions.UnaryRequest, 'Lane A request must be in the schema');
  assert.ok(schema.definitions.StreamClientFrame, 'Lane B client frames must be in the schema');
  assert.ok(schema.definitions.StreamServerFrame, 'Lane B server frames must be in the schema');
  assert.ok(schema.definitions.StreamSnapshot, 'Lane B durable state requires a snapshot frame');
  const requestProperties = schema.definitions.UnaryRequest.properties;
  assert.ok(requestProperties.correlation_id, 'Lane A request requires correlation_id');
  assert.ok(requestProperties.idempotency_key, 'Lane A request requires idempotency_key');
  assert.ok(
    schema.definitions.UnaryRequest.required.includes('correlation_id'),
    'Lane A request must require correlation_id',
  );
  assert.ok(
    schema.definitions.UnaryRequest.required.includes('idempotency_key'),
    'Lane A request must require idempotency_key',
  );
  assert.equal(requestProperties.principal, undefined, 'Principal belongs to authenticated transport state');
  assert.equal(requestProperties.actor, undefined, 'Actor belongs to a signed delegation capability');
  assert.equal(
    schema.definitions.StreamEvent.properties.sequence.type,
    'string',
    'stream sequence values must not lose precision in JavaScript',
  );
  assert.equal(
    schema.definitions.StreamEvent.properties.name.$ref,
    '#/definitions/CoreEventName',
    'stream events must use the generated event vocabulary',
  );

  if (operationsContract) {
    const expectedUnaryNames = operationsContract.operations
      .filter((op) => op.scope === 'core' && op.lane === 'unary')
      .map((op) => op.name);
    const schemaUnaryNames = schema.definitions.UnaryOperationName.enum;
    assert.equal(
      new Set(schemaUnaryNames).size,
      schemaUnaryNames.length,
      'UnaryOperationName enum must contain no duplicates',
    );
    assert.deepEqual(
      new Set(schemaUnaryNames),
      new Set(expectedUnaryNames),
      'every unary operation in operations.contract.json must appear once in schema UnaryOperationName, and no extra schema operation may exist',
    );
  }
}

async function main() {
  const [schemaText, generatedTs, generatedRustVersion, operationsContractText] = await Promise.all([
    readFile(schemaPath, 'utf8'),
    readFile(generatedTsPath, 'utf8'),
    readFile(generatedRustVersionPath, 'utf8'),
    readFile(operationsContractPath, 'utf8'),
  ]);
  verifyExecProtocolContract({
    schema: JSON.parse(schemaText),
    generatedTs,
    generatedRustVersion,
    operationsContract: JSON.parse(operationsContractText),
  });
  await verifyDaemonRequestCasing();
  console.log('execd protocol contract passed: schema, TypeScript, and Rust versions agree');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
