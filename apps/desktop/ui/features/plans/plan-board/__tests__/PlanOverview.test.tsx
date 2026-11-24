import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';

import { planFile, planItem } from '../../__tests__/plan-fixtures.js';
import type { PlanBoardItem } from '../../model/plan-board.js';
import { PlanOverview } from '../PlanOverview.js';

const NOW_MS = Date.parse('2026-10-02T14:30:00Z');

let host: HTMLDivElement;
let root: Root;

async function render(item: PlanBoardItem): Promise<void> {
  await act(async () => {
    root.render(<PlanOverview item={item} nowMs={NOW_MS} />);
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

test('shows awaiting-review guidance when only an earlier review exists, and switches once a fresh report arrives', async () => {
  await render(planItem({
    lane: 'reviewing',
    updatedAt: '2026-10-02T14:20:00Z',
    latestReview: { id: 'pass-1', reviewedAt: '2026-10-02T14:05:00Z', openCount: 2, totalCount: 2 },
  }));
  expect(host.textContent).toContain('Work is ready for review.');
  expect(host.textContent).not.toContain('Read the latest report in Reviews.');

  await render(planItem({
    lane: 'reviewing',
    updatedAt: '2026-10-02T14:20:00Z',
    latestReview: { id: 'pass-2', reviewedAt: '2026-10-02T14:25:00Z', openCount: 0, totalCount: 2 },
  }));
  expect(host.textContent).toContain('Read the latest report in Reviews.');
  expect(host.textContent).toContain('0 open of 2 findings');
});

test('the Checklist row lists every item inside the group, expanded on open', async () => {
  await render(planItem({
    checklistDone: 1,
    checklistTotal: 3,
    files: [
      planFile({
        checklist: {
          done: 1,
          total: 3,
          items: [
            { id: 'C1', text: 'Confirm port sources', done: true },
            { id: 'C2', text: 'Update README', done: false },
            { id: 'C3', text: 'Add a regression test', done: false },
          ],
        },
      }),
    ],
  }));

  expect(host.textContent).toContain('Checklist');
  expect(host.textContent).toContain('1 of 3 items done across 1 file');
  const toggle = host.querySelector<HTMLButtonElement>('[data-plan-overview-checklist-toggle]')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('true');

  const items = [...host.querySelectorAll('[data-plan-overview-checklist-item]')];
  expect(items.map((item) => item.textContent)).toEqual([
    'Done: Confirm port sources',
    'Not done: Update README',
    'Not done: Add a regression test',
  ]);
  // The list lives inside the same Settings group as the Checklist row.
  expect(host.querySelector('section [data-plan-overview-checklist]')).not.toBeNull();
  expect(host.querySelector('[data-plan-overview-checklist] input, [data-plan-overview-checklist-item] button')).toBeNull();

  await act(async () => { toggle.click(); });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('[data-plan-overview-checklist]')).toBeNull();

  await act(async () => { toggle.click(); });
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelectorAll('[data-plan-overview-checklist-item]')).toHaveLength(3);
});

test('omits the Summary row when summary is empty and renders it when present', async () => {
  await render(planItem({ invalidReason: 'Missing summary field', summary: '' }));
  expect(host.textContent).not.toContain('Summary');

  await render(planItem({ summary: 'One port source for both servers' }));
  expect(host.textContent).toContain('Summary');
  expect(host.textContent).toContain('One port source for both servers');
});
