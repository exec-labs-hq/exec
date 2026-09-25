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
const scheduleListDispatch = read('../src-tauri/crates/exec-daemon/src/dispatch/goals/schedule_list.rs');
const schedulesDispatch = read('../src-tauri/crates/exec-daemon/src/dispatch/goals/schedules.rs');
const trackingDispatch = read('../src-tauri/crates/exec-daemon/src/dispatch/goals/tracking.rs');
const goalTypes = read('../src-tauri/crates/exec-domain/src/store/goals/types.rs');

const DIRECT_GOAL_OPERATIONS = [
  'goal_archive',
  'goal_board_list',
  'goal_create',
  'goal_get',
  'goal_schedule_list',
  'goal_set_schedule',
  'goal_track_conversation',
  'goal_update',
] as const;

type GoalDispatchModule = 'mutations' | 'queries' | 'schedule_list' | 'schedules' | 'tracking';

const operationInputs: Record<(typeof DIRECT_GOAL_OPERATIONS)[number], readonly [GoalDispatchModule, string]> = {
  goal_archive: ['mutations', 'GoalArchiveArgs'],
  goal_board_list: ['queries', 'GoalBoardArgs'],
  goal_create: ['mutations', 'GoalCreateArgs'],
  goal_get: ['queries', 'GoalGetArgs'],
  goal_schedule_list: ['schedule_list', 'GoalScheduleListArgs'],
  goal_set_schedule: ['schedules', 'GoalSetScheduleArgs'],
  goal_track_conversation: ['tracking', 'GoalTrackConversationArgs'],
  goal_update: ['mutations', 'GoalUpdateArgs'],
};

const dispatchSource: Record<GoalDispatchModule, string> = {
  mutations: mutationDispatch,
  queries: queryDispatch,
  schedule_list: scheduleListDispatch,
  schedules: schedulesDispatch,
  tracking: trackingDispatch,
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

function dispatchesTo(name: string, handler: GoalDispatchModule): void {
  const route = new RegExp(`"${name}"[\\s\\S]{0,240}?=>\\s*(?:\\{\\s*)?${handler}::dispatch`);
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
    const source = dispatchSource[handler];
    const args = rustType(source, argsType);
    assert.match(args, /#\[serde\([^\n]*deny_unknown_fields[^\n]*\)\]/);
    assert.doesNotMatch(args, /\blane\s*:/, `${operation} must not accept a lane input`);
  }

  for (const type of ['CreateGoal', 'GoalPatch']) {
    assert.doesNotMatch(
      rustType(goalTypes, type),
      /\blane\s*:/,
      `${type} must not provide a Goal lane write path`,
    );
  }
});
