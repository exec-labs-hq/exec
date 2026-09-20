import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { groupGoalsForBoard, type GoalBoardItem } from '../../model/goal-board.js';
import { GoalBoardLane } from '../GoalBoardLane.js';

const here = dirname(fileURLToPath(import.meta.url));
let host: HTMLDivElement;
let root: Root;

function recurringGoal(): GoalBoardItem {
  return {
    goal: {
      id: 'goal_1', userId: 'user_1', organizationId: '', repositoryId: 'repo_1', slug: 'nightly', key: 'EXE-21',
      title: 'Check dependency drift', objective: 'Review dependencies.', origin: 'schedule', planId: null,
      priority: 'none', version: 1, createdAtMs: 1, updatedAtMs: 30, archivedAtMs: null,
    },
    latestRun: { id: 'run_30', goalId: 'goal_1', threadId: 'thread_1', attemptNo: 30, reseatCount: 0, phase: 'running', outcome: null, briefSnapshot: 'Checking dependencies.' },
    lane: 'running', repository: { name: 'Exec', branch: 'main' }, schedule: { cadenceLabel: 'Daily at 09:00' }, localWorkers: { working: 3, queued: 1 },
  };
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('AC8 renders one card when a recurring Goal has thirty Runs', async () => {
  const item = recurringGoal();
  const grouped = groupGoalsForBoard([item]);
  expect(grouped.running).toEqual([item]);
  await act(async () => {
    root.render(<GoalBoardLane meta={{ id: 'running', title: 'Running', empty: 'Nothing running.' }} items={grouped.running} onOpen={() => undefined} />);
  });
  expect(host.querySelectorAll('[data-goal-card]')).toHaveLength(1);
  expect(host.textContent).toContain('run 30');
});

test('T-10 proves Goal operation request DTOs never accept a lane', () => {
  const rootPath = resolve(here, '../../../../../src-tauri/crates/exec-daemon/src/dispatch/goals');
  for (const file of ['mutations.rs', 'queries.rs', 'files.rs']) {
    const source = readFileSync(resolve(rootPath, file), 'utf8');
    expect(source).toContain('deny_unknown_fields');
    for (const match of source.matchAll(/struct\s+\w+Args\s*\{([\s\S]*?)\n\}/g)) {
      expect(match[1]).not.toMatch(/^\s*lane\s*:/m);
    }
  }
});
