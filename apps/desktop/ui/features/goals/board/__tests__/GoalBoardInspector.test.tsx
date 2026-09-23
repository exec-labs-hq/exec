import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { GoalBoardItem } from '../../model/goal-board.js';
import { GoalBoardInspector } from '../GoalBoardInspector.js';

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
    lane: 'running',
    repository: { name: 'Exec Console', branch: 'feat/oauth' },
    schedule: null,
    localWorkers: null,
    ...overrides,
  };
}

async function renderInspector(value: GoalBoardItem, onClose = vi.fn(), onOpenInWorkspace = vi.fn()): Promise<void> {
  await act(async () => {
    root.render(
      <GoalBoardInspector
        item={value}
        onClose={onClose}
        onOpenInWorkspace={onOpenInWorkspace}
      />
    );
  });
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

test('renders Assigned agent outside card and hides delegated workers for simple chat', async () => {
  const simpleChat = item({
    latestRun: {
      id: 'run_1', goalId: 'goal_1', threadId: 'thread_1', attemptNo: 1, phase: 'running',
      reseatCount: 0, outcome: null, briefSnapshot: 'Simple chat task.',
    },
    localWorkers: { working: 1, queued: 0 },
    harnessId: 'codex',
  });
  await renderInspector(simpleChat);

  const agentSection = host.querySelector('[data-goal-inspector-agent]');
  expect(agentSection).not.toBeNull();
  expect(agentSection?.textContent).toContain('Assigned agent');
  expect(agentSection?.textContent).toContain('Coding agent harness');
  expect(agentSection?.textContent).not.toContain('Orchestrator');
  expect(host.querySelector('[data-goal-inspector-workers]')).toBeNull();
});

test('renders Lead agent with Orchestrator badge and delegated workers when delegating', async () => {
  const delegatedRun = item({
    latestRun: {
      id: 'run_2', goalId: 'goal_1', threadId: 'thread_2', attemptNo: 1, phase: 'running',
      reseatCount: 0, outcome: null, briefSnapshot: 'Complex delegated run.',
    },
    localWorkers: { working: 3, queued: 0 },
    harnessId: 'codex',
  });
  await renderInspector(delegatedRun);

  const agentSection = host.querySelector('[data-goal-inspector-agent]');
  expect(agentSection).not.toBeNull();
  expect(agentSection?.textContent).toContain('Lead agent');
  expect(agentSection?.textContent).toContain('Orchestrator');
  expect(agentSection?.textContent).toContain('Lead orchestrator');

  const workersSection = host.querySelector('[data-goal-inspector-workers]');
  expect(workersSection).not.toBeNull();
  expect(workersSection?.textContent).toContain('Delegated workers');
  expect(workersSection?.textContent).toContain('2');
});

test('invokes onClose when Escape key is pressed', async () => {
  const onClose = vi.fn();
  await renderInspector(item(), onClose);

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('invokes onOpenInWorkspace when button is clicked', async () => {
  const onOpenInWorkspace = vi.fn();
  await renderInspector(item(), vi.fn(), onOpenInWorkspace);

  const button = host.querySelector<HTMLButtonElement>('button:has-text("Open in Workspace")') ||
    Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Open in Workspace'));
  expect(button).toBeDefined();
  await act(async () => button?.click());
  expect(onOpenInWorkspace).toHaveBeenCalledTimes(1);
});
