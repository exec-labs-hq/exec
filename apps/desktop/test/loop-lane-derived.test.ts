/**
 * No direct Loop operation accepts or stores a lane: a Loop's progress is
 * read from its Runs, never written.
 *
 * This source contract protects the only remote write boundary for direct Loop
 * operations. It intentionally reads the authored operation inventory and the
 * Rust request types together, so adding an operation cannot silently bypass
 * the lane-free mutation contract.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

type Operation = {
  name: string;
  area: string;
  lane: string;
  scope: string;
};

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const contract = JSON.parse(
  read('../../../packages/core/src/exec-protocol/operations.contract.json'),
) as { operations: Operation[] };
const loopDispatch = read('../src-tauri/crates/exec-daemon/src/dispatch/loops.rs');
const queryDispatch = read('../src-tauri/crates/exec-daemon/src/dispatch/loops/queries.rs');
const mutationDispatch = read('../src-tauri/crates/exec-daemon/src/dispatch/loops/mutations.rs');
const scheduleListDispatch = read('../src-tauri/crates/exec-daemon/src/dispatch/loops/schedule_list.rs');
const schedulesDispatch = read('../src-tauri/crates/exec-daemon/src/dispatch/loops/schedules.rs');
const loopTypes = read('../src-tauri/crates/exec-domain/src/store/loops/types.rs');
const scheduleTypes = read('../src-tauri/crates/exec-domain/src/store/loops/schedule_types.rs');

const DIRECT_LOOP_OPERATIONS = [
  'loop_archive',
  'loop_get',
  'loop_list',
  'loop_save',
] as const;

type LoopDispatchModule = 'mutations' | 'queries' | 'schedule_list' | 'schedules';

const operationInputs: Record<(typeof DIRECT_LOOP_OPERATIONS)[number], readonly [LoopDispatchModule, string]> = {
  loop_archive: ['mutations', 'LoopArchiveArgs'],
  loop_get: ['queries', 'LoopGetArgs'],
  loop_list: ['schedule_list', 'LoopScheduleListArgs'],
  loop_save: ['schedules', 'LoopSetScheduleArgs'],
};

const dispatchSource: Record<LoopDispatchModule, string> = {
  mutations: mutationDispatch,
  queries: queryDispatch,
  schedule_list: scheduleListDispatch,
  schedules: schedulesDispatch,
};

function rustType(source: string, name: string): string {
  const structStart = source.indexOf(`struct ${name}`);
  const enumStart = source.indexOf(`enum ${name}`);
  const typeStart = structStart >= 0 ? structStart : enumStart;
  assert.notEqual(typeStart, -1, `missing ${name}`);
  const bodyStart = source.indexOf('{', typeStart);
  assert.notEqual(bodyStart, -1, `missing body for ${name}`);
  const attributesStart = source.lastIndexOf('#[derive', typeStart);
  const structEnd = source.indexOf('\n}', bodyStart);
  assert.notEqual(structEnd, -1, `unterminated ${name}`);
  return source.slice(attributesStart, structEnd + 2);
}

function dispatchesTo(name: string, handler: LoopDispatchModule): void {
  const route = new RegExp(`"${name}"[\\s\\S]{0,240}?=>\\s*(?:\\{\\s*)?${handler}::dispatch`);
  assert.match(loopDispatch, route, `${name} must stay behind ${handler} request validation`);
}

test('Loop lane is derived: supported Loop operations have no lane input or storage patch', () => {
  const contractOperations = contract.operations
    .filter((operation) => operation.area === 'loops' && DIRECT_LOOP_OPERATIONS.some((name) => name === operation.name))
    .map((operation) => operation.name)
    .sort();
  assert.deepEqual(contractOperations, [...DIRECT_LOOP_OPERATIONS].sort());

  for (const operation of contract.operations.filter(
    (candidate) => candidate.area === 'loops' && DIRECT_LOOP_OPERATIONS.includes(candidate.name as (typeof DIRECT_LOOP_OPERATIONS)[number]),
  )) {
    assert.equal(operation.scope, 'core', `${operation.name} must remain a core operation`);
    assert.equal(operation.lane, 'unary', `${operation.name} must use strict unary decoding`);
  }

  for (const [operation, [handler, argsType]] of Object.entries(operationInputs)) {
    dispatchesTo(operation, handler);
    const source = dispatchSource[handler];
    const args = rustType(source, argsType);
    assert.match(args, /#\[serde\([^\n]*deny_unknown_fields[^\n]*\)\]/);
    assert.doesNotMatch(args, /\blane\s*:/, `${operation} must not accept a lane input`);
  }

  for (const type of ['CreateUnscheduledLoop', 'CreateLoop']) {
    assert.doesNotMatch(
      rustType(type === 'CreateLoop' ? scheduleTypes : loopTypes, type),
      /\blane\s*:/,
      `${type} must not provide a Loop lane write path`,
    );
  }
});
