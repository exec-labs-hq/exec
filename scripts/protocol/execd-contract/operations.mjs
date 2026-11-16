//! Derive the operation artifacts from the authored operations contract.
//!
//! Two outputs: the TypeScript operation manifest (which feeds `protocol.ts` and
//! therefore the Rust operation-name types) and the JSON command inventory (read
//! by the daemon conformance ledger). Types derive from the runtime manifest so
//! operation names and lane membership have one generated representation.

import { GENERATED_HEADER } from './paths.mjs';

/** The TypeScript operation manifest and the three operation-name unions. */
export function renderOperationManifest(operations) {
  const core = operations.filter((op) => op.scope === 'core');
  const entries = core.map((op) => `  { name: '${op.name}', area: '${op.area}', lane: '${op.lane}' },`);
  return [
    GENERATED_HEADER,
    'export const CORE_OPERATION_MANIFEST = [',
    ...entries,
    '] as const;',
    '',
    "export type CoreOperationName = (typeof CORE_OPERATION_MANIFEST)[number]['name'];",
    "export type UnaryOperationName = Extract<(typeof CORE_OPERATION_MANIFEST)[number], { lane: 'unary' }>['name'];",
    "export type StreamOperationName = Extract<(typeof CORE_OPERATION_MANIFEST)[number], { lane: 'stream' }>['name'];",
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
