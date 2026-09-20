import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { TeamGoalBoardItem } from '../../model/goal-board.js';
import { GoalBoardCard } from '../GoalBoardCard.js';

let host: HTMLDivElement;
let root: Root;

const teamGoal: TeamGoalBoardItem = {
  isLocal: false,
  goal: {
    id: 'goal_1', userId: 'user_2', organizationId: 'org_1', repositoryId: 'repo_1', slug: 'reduce-flakes',
    key: 'EXE-14', title: 'Reduce flakes', objective: 'Repair the flaky tests.', origin: 'schedule',
    planId: 'plan_1', priority: 'high', version: 1, createdAtMs: 1, updatedAtMs: Date.now(), archivedAtMs: null,
  },
  latestRun: { id: 'run_1', goalId: 'goal_1', attemptNo: 1, phase: 'running', outcome: null, progressSummary: 'Review the rollout checks.' },
  lane: 'running', repository: { name: 'vox', branch: null }, schedule: null, ownerDisplayName: 'Ada',
  plan: { id: 'plan_1', title: 'Release checklist' },
};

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

test('T-25 renders a teammate progress summary and Plan link without local controls', async () => {
  const onOpenPlan = vi.fn();
  await act(async () => {
    root.render(<GoalBoardCard item={teamGoal} laneTitle="Running" onOpenPlan={onOpenPlan} />);
  });

  expect(host.textContent).toContain("Running on Ada's machine");
  expect(host.querySelector('[data-goal-progress]')?.textContent).toBe('Review the rollout checks.');
  const plan = host.querySelector<HTMLAnchorElement>('[data-goal-plan-link]');
  expect(plan?.textContent).toContain('Release checklist');
  expect(plan?.getAttribute('href')).toBe('#archived-plan:plan_1');
  await act(async () => plan?.click());
  expect(onOpenPlan).toHaveBeenCalledWith('plan_1');
  expect(host.querySelector('[data-goal-owner]')?.textContent).toBe('Ada');
  expect(host.querySelector('[aria-label^="Open goal"]')).toBeNull();
  expect(host.querySelector('[aria-label^="Continue"]')).toBeNull();
  expect(host.querySelector('[aria-label^="Review"]')).toBeNull();
  expect(host.textContent).not.toContain('working');
});
