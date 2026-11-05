import { expect, test } from 'vitest';
import type { WorkerView } from '../../orchestration/public.js';
import { personalFailureCause } from '../model/personal-failure-copy.js';

const failed = (failureCode: string, waitingOn?: { title: string }): WorkerView =>
  ({ liveness: 'failed', failureCode, waitingOn } as unknown as WorkerView);

// Mirrors the closed causes in src-tauri/crates/exec-domain/src/store/notifications/personal_display.rs.
// Only the shared cause sentence is pinned; navigation advice may differ by surface.
test.each([
  ['rate_limited', 'This agent reached its usage limit for now.'],
  ['app_restart', 'Exec restarted before this finished.'],
  ['interrupted_before_start', 'Exec restarted before this finished.'],
  ['agent_unavailable', 'This agent is not available right now.'],
  ['dependency_failed', 'Earlier work did not finish, so this could not start.'],
  ['terminated_by_signal', 'This was interrupted before it finished.'],
])('%s uses the same cause as the native notification copy', (code, copy) => {
  expect(personalFailureCause(failed(code))).toBe(copy);
});

test('a named dependency keeps its title in the same sentence shape', () => {
  expect(personalFailureCause(failed('dependency_failed', { title: 'Research' })))
    .toBe('Research did not finish, so this could not start.');
});
