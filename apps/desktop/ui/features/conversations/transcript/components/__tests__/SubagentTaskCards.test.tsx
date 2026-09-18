import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';

import type { HarnessSubagentTask } from '../../../../../entities/harness/model/ledger.js';
import { SubagentTaskCards } from '../SubagentTaskCards.js';

let host: HTMLDivElement;
let root: Root;

const tasks: HarnessSubagentTask[] = [
  {
    id: 'child-planner', spawnTurnId: 'turn-1', label: 'Planner', role: 'Planner',
    status: 'working', startedAt: 1, updatedAt: 1, completedAt: null,
  },
  {
    id: 'child-implementer', spawnTurnId: 'turn-1', label: 'Implementer', role: 'Implementer',
    status: 'completed', startedAt: 1, updatedAt: 2, completedAt: 2,
  },
  {
    id: 'child-reviewer', spawnTurnId: 'turn-1', label: 'Reviewer', role: 'Reviewer',
    status: 'failed', startedAt: 1, updatedAt: 3, completedAt: 3,
  },
];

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

test('renders provider child lifecycle inside the parent conversation, not as a delegated worker', async () => {
  await act(async () => {
    root.render(<SubagentTaskCards tasks={tasks} />);
    await Promise.resolve();
  });

  const section = host.querySelector('[aria-label="Agent sub-tasks"]');
  expect(section?.textContent).toContain('Inside this coding agent');
  expect(section?.textContent).toContain('Planner');
  expect(section?.textContent).toContain('Working');
  expect(section?.textContent).toContain('Implementer');
  expect(section?.textContent).toContain('Done');
  expect(section?.textContent).toContain('Reviewer');
  expect(section?.textContent).toContain('Couldn\u2019t finish');
  // One working child is announced in the header.
  expect(section?.textContent).toContain('1 working');
  // Dense rows, each expandable, inside a single card container.
  expect(section?.querySelectorAll('li')).toHaveLength(3);
  expect(host.querySelector('.rounded-card')).not.toBeNull();
  const rows = host.querySelectorAll('button[aria-expanded]');
  expect(rows).toHaveLength(3);
  expect(rows[0]?.getAttribute('aria-expanded')).toBe('false');
});

test('expands a row into a focused detail and collapses back', async () => {
  await act(async () => {
    root.render(<SubagentTaskCards tasks={tasks} />);
    await Promise.resolve();
  });

  const row = host.querySelector('button[aria-expanded]') as HTMLButtonElement;
  expect(host.querySelector('dl')).toBeNull();

  await act(async () => {
    row.click();
    await Promise.resolve();
  });
  expect(row.getAttribute('aria-expanded')).toBe('true');
  const detail = host.querySelector('dl');
  expect(detail).not.toBeNull();
  expect(detail?.getAttribute('id')).toBe(row.getAttribute('aria-controls'));

  await act(async () => {
    row.click();
    await Promise.resolve();
  });
  expect(row.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('dl')).toBeNull();
});

test('renders nothing before the first explicit child task exists', async () => {
  await act(async () => {
    root.render(<SubagentTaskCards tasks={[]} />);
    await Promise.resolve();
  });

  expect(host.textContent).toBe('');
});
