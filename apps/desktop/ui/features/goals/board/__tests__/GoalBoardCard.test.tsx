import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { GoalBoardItem } from '../../model/goal-board.js';
import { GoalBoardCard } from '../GoalBoardCard.js';

let host: HTMLDivElement;
let root: Root;

function item(overrides: Partial<GoalBoardItem> = {}): GoalBoardItem {
  return {
    goal: {
      id: 'goal_1', userId: 'user_1', organizationId: '', repositoryId: 'repo_1', slug: 'oauth', key: 'EXE-14',
      title: 'Add OAuth device flow', objective: 'Implement the device flow.', origin: 'chat', planId: null,
      priority: 'none', version: 1, createdAtMs: 1, updatedAtMs: Date.now(), archivedAtMs: null,
    },
    latestRun: null,
    lane: 'scheduled',
    repository: { name: 'Exec Console', branch: 'feat/oauth' },
    schedule: null,
    localWorkers: null,
    ...overrides,
  };
}

function pausedGoal(): GoalBoardItem {
  return item({
    lane: 'needs_you',
    latestRun: {
      id: 'run_2', goalId: 'goal_1', threadId: 'thread_1', attemptNo: 2, phase: 'needs_human',
      reseatCount: 0, outcome: null, briefSnapshot: 'Continue the implementation.',
    },
  });
}

async function render(value: GoalBoardItem, onContinueRun = vi.fn(), onOpen = vi.fn()): Promise<void> {
  await act(async () => {
    root.render(<GoalBoardCard item={value} laneTitle="Needs you" onOpen={onOpen} onContinueRun={onContinueRun} onReview={onOpen} />);
  });
}

function staticMarkup(): string {
  const card = host.querySelector<HTMLElement>('[data-goal-card]')?.cloneNode(true) as HTMLElement;
  card.querySelector('[data-goal-live-line]')?.remove();
  card.querySelector('[data-goal-status]')?.remove();
  card.querySelector('[data-goal-summary]')!.textContent = '';
  card.removeAttribute('aria-label');
  card.querySelectorAll('[aria-label]').forEach((node) => node.removeAttribute('aria-label'));
  return card.outerHTML;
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

test('D1 keeps the static card shape and adds the origin chip without a Run', async () => {
  await render(item());
  const withoutRun = staticMarkup();
  expect(host.querySelector('[data-goal-live-line]')).toBeNull();
  expect(host.querySelector('[data-goal-origin]')?.textContent).toBe('chat');

  await render(pausedGoal());
  expect(staticMarkup()).toBe(withoutRun);
});

test('renders the latest Run objective in the existing summary position', async () => {
  await render(pausedGoal());
  expect(host.querySelector('p')?.textContent).toBe('Continue the implementation.');
});

test('renders the locally-authoritative priority without a cloud mutation path', async () => {
  await render(item({ goal: { ...item().goal, priority: 'high' } }));
  expect(host.querySelector('[aria-label="Priority: high"]')).not.toBeNull();
});

test('D2 renders live status and run metadata when a Run exists', async () => {
  await render(pausedGoal());
  const lines = host.querySelectorAll('[data-goal-live-line]');
  expect(lines).toHaveLength(1);
  expect(lines[0]?.textContent).toContain('Paused - needs you');
  expect(lines[0]?.textContent).toContain('run 2');
});

test('D5 puts Unblock after the card target and keeps it as an independent action', async () => {
  const onContinueRun = vi.fn();
  const onOpen = vi.fn();
  await render(pausedGoal(), onContinueRun, onOpen);
  const buttons = host.querySelectorAll<HTMLButtonElement>('button');
  expect(buttons[0]?.getAttribute('aria-label')).toContain('Open goal');
  expect(buttons[1]?.textContent).toBe('Unblock');
  expect(buttons[1]?.closest('[aria-hidden="true"]')).toBeNull();
  await act(async () => buttons[1]?.click());
  expect(onContinueRun).toHaveBeenCalledWith(pausedGoal().latestRun);
  expect(onOpen).not.toHaveBeenCalled();
});

test('does not duplicate coding agent icon in live line for single worker run', async () => {
  const runningItem = item({
    lane: 'running',
    latestRun: {
      id: 'run_1', goalId: 'goal_1', threadId: 'thread_1', attemptNo: 1, phase: 'running',
      reseatCount: 0, outcome: null, briefSnapshot: 'Working on code.',
    },
    localWorkers: { working: 1, queued: 0 },
    harnessId: 'codex',
  });
  await render(runningItem);
  const liveLine = host.querySelector('[data-goal-live-line]');
  expect(liveLine).not.toBeNull();
  expect(host.querySelector('[data-goal-worker-icon]')).toBeNull();
  expect(host.querySelector('[data-goal-worker-cluster]')).toBeNull();
  expect(liveLine?.textContent).toContain('1 active worker');
});

test('renders worker delegation cluster on the left when delegating to multiple workers', async () => {
  const delegatingItem = item({
    lane: 'running',
    latestRun: {
      id: 'run_1', goalId: 'goal_1', threadId: 'thread_1', attemptNo: 1, phase: 'running',
      reseatCount: 0, outcome: null, briefSnapshot: 'Delegated benchmark run.',
    },
    localWorkers: { working: 3, queued: 0 },
    harnessId: 'codex',
  });
  await render(delegatingItem);
  const liveLine = host.querySelector('[data-goal-live-line]');
  expect(liveLine).not.toBeNull();
  expect(host.querySelector('[data-goal-worker-cluster]')).not.toBeNull();
  expect(liveLine?.textContent).toContain('3 active workers');
});

