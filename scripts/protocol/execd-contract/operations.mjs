//! Derive the operation artifacts from the authored operations contract.
//!
//! Two outputs: the TypeScript operation manifest (which feeds `protocol.ts` and
//! therefore the Rust operation-name types) and the JSON command inventory (read
//! by the daemon conformance ledger). The manifest rendering is byte-for-byte
//! the historical format so promoting to a contract introduces zero type drift.

import { GENERATED_HEADER } from './paths.mjs';

/** The TypeScript operation manifest and the three operation-name unions. */
export function renderOperationManifest(operations) {
  const core = operations.filter((op) => op.scope === 'core');
  const entries = core.map((op) => `  { name: '${op.name}', area: '${op.area}', lane: '${op.lane}' },`);
  const namesFor = (lane) => core.filter((op) => op.lane === lane).map((op) => op.name);
  const renderNames = (typeName, names) => [
    `export type ${typeName} =`,
    ...names.map((name) => `  | '${name}'`),
    ';',
  ];
  return [
    GENERATED_HEADER,
    'export const CORE_OPERATION_MANIFEST = [',
    ...entries,
    '] as const;',
    '',
    ...renderNames('CoreOperationName', core.map((op) => op.name)),
    '',
    ...renderNames('UnaryOperationName', namesFor('unary')),
    '',
    ...renderNames('StreamOperationName', namesFor('stream')),
    '',
  ].join('\n');
}

/** The JSON command inventory the daemon conformance ledger reads. */
export function renderCommandInventory(operations) {
  const inventory = {
    schema_version: 1,
    command_count: operations.length,
    core_command_count: operations.filter((op) => op.scope === 'core').length,
    shell_command_count: operations.filter((op) => op.scope === 'shell').length,
    commands: operations.map((op) => ({
      name: op.name,
      scope: op.scope,
      lane: op.lane,
      area: op.area,
    })),
  };
  return `${JSON.stringify(inventory, null, 2)}\n`;
}
