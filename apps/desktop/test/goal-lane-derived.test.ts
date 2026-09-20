/**
 * The board lane is a read model derived from the newest Run.
 *
 * This source contract protects the only remote write boundary for direct Goal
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
const goalDispatch = read('../src-tauri/crates/exec-daemon/src/dispatch/goals.rs');
const queryDispatch = read('../src-tauri/crates/exec-daemon/src/dispatch/goals/queries.rs');
const mutationDispatch = read('../src-tauri/crates/exec-daemon/src/dispatch/goals/mutations.rs');
const goalTypes = read('../src-tauri/crates/exec-domain/src/store/goals/types.rs');

const DIRECT_GOAL_OPERATIONS = [
  'goal_archive',
  'goal_attach_plan',
  'goal_board_list',
  'goal_create',
  'goal_get',
  'goal_update',
] as const;

const operationInputs: Record<(typeof DIRECT_GOAL_OPERATIONS)[number], readonly [string, string]> = {
  goal_archive: ['mutations', 'GoalArchiveArgs'],
  goal_attach_plan: ['mutations', 'GoalAttachPlanArgs'],
  goal_board_list: ['queries', 'GoalBoardArgs'],
  goal_create: ['mutations', 'GoalCreateArgs'],
  goal_get: ['queries', 'GoalGetArgs'],
  goal_update: ['mutations', 'GoalUpdateArgs'],
};

function rustStruct(source: string, name: string): string {
  const structStart = source.indexOf(`struct ${name}`);
  assert.notEqual(structStart, -1, `missing ${name}`);
  const bodyStart = source.indexOf('{', structStart);
  assert.notEqual(bodyStart, -1, `missing body for ${name}`);
  const attributesStart = source.lastIndexOf('#[derive', structStart);
  const structEnd = source.indexOf('\n}', bodyStart);
  assert.notEqual(structEnd, -1, `unterminated ${name}`);
  return source.slice(attributesStart, structEnd + 2);
}

function dispatchesTo(name: string, handler: string): void {
  const route = new RegExp(`"${name}"[\\s\\S]{0,240}?=>\\s*\\{\\s*${handler}::dispatch`);
  assert.match(goalDispatch, route, `${name} must stay behind ${handler} request validation`);
}

test('Goal lane is derived: supported Goal operations have no lane input or storage patch', () => {
  const contractOperations = contract.operations
    .filter((operation) => operation.area === 'goals' && operation.name.startsWith('goal_'))
    .map((operation) => operation.name)
    .sort();
  assert.deepEqual(contractOperations, [...DIRECT_GOAL_OPERATIONS].sort());

  for (const operation of contract.operations.filter(
    (candidate) => candidate.area === 'goals' && DIRECT_GOAL_OPERATIONS.includes(candidate.name as (typeof DIRECT_GOAL_OPERATIONS)[number]),
  )) {
    assert.equal(operation.scope, 'core', `${operation.name} must remain a core operation`);
    assert.equal(operation.lane, 'unary', `${operation.name} must use strict unary decoding`);
  }

  for (const [operation, [handler, argsType]] of Object.entries(operationInputs)) {
    dispatchesTo(operation, handler);
    const source = handler === 'queries' ? queryDispatch : mutationDispatch;
    const args = rustStruct(source, argsType);
    assert.match(args, /#\[serde\(rename_all = "snake_case", deny_unknown_fields\)\]/);
    assert.doesNotMatch(args, /\blane\s*:/, `${operation} must not accept a lane input`);
  }

  for (const type of ['CreateGoal', 'GoalPatch']) {
    assert.doesNotMatch(
      rustStruct(goalTypes, type),
      /\blane\s*:/,
      `${type} must not provide a Goal lane write path`,
    );
  }
});
