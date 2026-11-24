import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { planFile, planItem } from '../../__tests__/plan-fixtures.js';
import type { PlanBoardItem } from '../../model/plan-board.js';
import { PlanBoardCard } from '../PlanBoardCard.js';

let host: HTMLDivElement;
let root: Root;
const onOpen = vi.fn();

const withChecklists = planItem({
  lane: 'building',
  checklistDone: 4,
  checklistTotal: 5,
  files: [
    planFile({ checklist: { done: 3, total: 3, items: [
      { id: 'C1', text: 'Confirm port sources', done: true },
      { id: 'C2', text: 'Update README', done: true },
      { id: 'C3', text: 'Add a regression test', done: true },
    ] } }),
    planFile({ name: 'request.md', label: 'Request', kind: 'request', status: null }),
    planFile({
      name: 'technical-prd-01-port-config.md', label: 'Tech PRD 1', topic: 'Port config', kind: 'technical-prd', status: 'building',
      checklist: { done: 1, total: 2, items: [
        { id: 'C1', text: 'Add src/config/port.ts', done: true },
        { id: 'C2', text: 'Point both servers at it', done: false },
      ] },
    }),
  ],
});

async function render(item: PlanBoardItem): Promise<void> {
  await act(async () => root.render(<PlanBoardCard item={item} laneTitle="Building" onOpen={onOpen} />));
}

const click = async (selector: string, index = 0): Promise<void> => {
  await act(async () => { host.querySelectorAll<HTMLButtonElement>(selector)[index]!.click(); });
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
  vi.clearAllMocks();
});

test('says only what the column cannot: id, a non-feature kind, and a need for a person', async () => {
  await render(planItem());
  expect(host.textContent).toContain('EXE-42');
  expect(host.querySelector('[data-plan-kind]')).toBeNull();
  expect(host.querySelector('[data-plan-attention]')?.textContent).toBe('Awaiting approval');

  await render(planItem({ lane: 'building', kind: 'bug' }));
  expect(host.querySelector('[data-plan-kind]')?.textContent).toBe('Bug');
  expect(host.querySelector('[data-plan-attention]')).toBeNull();

  await render(planItem({ invalidReason: 'The status is not allowed (line 5)', summary: '' }));
  // A broken header is an icon, not text; its name and tooltip carry the reason.
  expect(host.querySelector('[data-plan-attention]')?.textContent).toBe('');
  expect(host.querySelector('[data-plan-attention]')?.getAttribute('aria-label')).toBe('Invalid header');
  expect(host.querySelector('[data-plan-summary]')).toBeNull();
});

test('open findings in the newest review show on the card and in its name', async () => {
  const review = { id: 'r', reviewedAt: '2026-10-03T14:30:15Z', totalCount: 3 };
  await render(planItem({ lane: 'building', latestReview: { ...review, openCount: 2 } }));
  expect(host.querySelector('[data-plan-review]')?.textContent).toBe('2 open findings');
  expect(host.querySelector('article')?.getAttribute('aria-label')).toContain('Building, 2 open findings');

  await render(planItem({ lane: 'building', latestReview: { ...review, openCount: 0 } }));
  expect(host.querySelector('[data-plan-review]')).toBeNull();

  await render(planItem({ latestReview: { ...review, openCount: 1 } }));
  expect(host.querySelector('[data-plan-review]')?.textContent).toBe('1 open finding');
  expect(host.querySelector('[data-plan-attention]')?.textContent).toBe('Awaiting approval');
});

test('the card body opens the overview', async () => {
  await render(withChecklists);
  await click('[data-plan-open]');
  expect(onOpen).toHaveBeenCalledWith({ folder: 'EXE-42-port-config', tab: 'overview' });
});

test('an in-review card opens Reviews when its report is available', async () => {
  await render(planItem({ lane: 'reviewing' }));
  await click('[data-plan-open]');
  expect(onOpen).toHaveBeenLastCalledWith({ folder: 'EXE-42-port-config', tab: 'overview' });

  await render(planItem({ lane: 'reviewing', latestReview: { id: 'r', reviewedAt: '2026-10-02T14:05:00Z', openCount: 0, totalCount: 0 } }));
  await click('[data-plan-open]');
  expect(onOpen).toHaveBeenLastCalledWith({ folder: 'EXE-42-port-config', tab: 'reviews' });
});

test('hides stale review badges and opens Overview when a plan re-enters review after an earlier pass', async () => {
  await render(planItem({
    lane: 'reviewing',
    updatedAt: '2026-10-02T14:10:00Z',
    latestReview: { id: 'pre', reviewedAt: '2026-10-02T14:00:00Z', openCount: 2, totalCount: 2 },
  }));
  expect(host.querySelector('[data-plan-review]')).toBeNull();
  expect(host.querySelector('article')?.getAttribute('aria-label')).not.toContain('open findings');
  await click('[data-plan-open]');
  expect(onOpen).toHaveBeenLastCalledWith({ folder: 'EXE-42-port-config', tab: 'overview' });

  await render(planItem({
    lane: 'reviewing',
    updatedAt: '2026-10-02T14:20:00Z',
    latestReview: { id: 'pass-1', reviewedAt: '2026-10-02T14:05:00Z', openCount: 1, totalCount: 1 },
  }));
  expect(host.querySelector('[data-plan-review]')).toBeNull();
  await click('[data-plan-open]');
  expect(onOpen).toHaveBeenLastCalledWith({ folder: 'EXE-42-port-config', tab: 'overview' });
});

test('collapsed and expanded controls share the card hover without a separate surface wash', async () => {
  await render(withChecklists);
  const card = host.querySelector<HTMLElement>('[data-plan-card]')!;
  expect(card.classList.contains('interactive-card')).toBe(true);
  expect(card.querySelectorAll('.interactive-surface')).toHaveLength(0);

  await click('[data-plan-toggle]');
  expect(card.querySelectorAll('[data-plan-checklist-group]')).toHaveLength(2);
  expect(card.querySelectorAll('.interactive-surface')).toHaveLength(0);
  for (const button of card.querySelectorAll('button')) {
    expect(button.classList.contains('focus-visible:ring-2')).toBe(true);
  }

  await click('[data-plan-checklist-group]');
  await click('[data-plan-toggle]');
  expect(card.querySelector('[data-plan-checklist]')).toBeNull();
  expect(card.querySelectorAll('.interactive-surface')).toHaveLength(0);
});

test('the progress row toggles the checklist without opening the drawer', async () => {
  await render(withChecklists);
  const toggle = host.querySelector<HTMLButtonElement>('[data-plan-toggle]')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(toggle.getAttribute('aria-label')).toBe('Show checklist, 4 of 5 done');
  expect(host.querySelector('[data-plan-checklist]')).toBeNull();

  await click('[data-plan-toggle]');

  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector(`#${CSS.escape(toggle.getAttribute('aria-controls')!)}`)).not.toBeNull();
  expect(onOpen).not.toHaveBeenCalled();
});

test('each file collapses on its own, starting with only the first unfinished file open', async () => {
  await render(withChecklists);
  await click('[data-plan-toggle]');
  const groups = () => [...host.querySelectorAll<HTMLButtonElement>('[data-plan-checklist-group]')];

  expect(groups().map((group) => group.textContent)).toEqual(['Plan3/3', 'Tech PRD 1Port config1/2']);
  expect(groups().map((group) => group.getAttribute('aria-expanded'))).toEqual(['false', 'true']);
  expect(host.querySelectorAll('[data-plan-checklist-item]')).toHaveLength(2);

  await click('[data-plan-checklist-group]', 0);
  expect(host.querySelectorAll('[data-plan-checklist-item]')).toHaveLength(5);
  await click('[data-plan-checklist-group]', 1);
  expect(host.querySelectorAll('[data-plan-checklist-item]')).toHaveLength(3);
  expect(onOpen).not.toHaveBeenCalled();
});

test('checklist items are a read-only mirror with no ids and a spoken state', async () => {
  await render(withChecklists);
  await click('[data-plan-toggle]');
  const items = [...host.querySelectorAll('[data-plan-checklist-item]')];

  expect(items.map((item) => item.textContent)).toEqual(['Done: Add src/config/port.ts', 'Not done: Point both servers at it']);
  expect(host.querySelector('[data-plan-checklist] input, [data-plan-checklist-item] button')).toBeNull();
  expect(host.querySelector('[data-plan-checklist]')!.textContent).not.toMatch(/\bC\d\b/u);
});

test('the open icon on a file row opens that file', async () => {
  await render(withChecklists);
  await click('[data-plan-toggle]');
  await click('[data-plan-checklist-open]', 1);
  expect(onOpen).toHaveBeenCalledWith({ folder: 'EXE-42-port-config', tab: 'technical-prd-01-port-config.md' });
});

test('a plan without a checklist has no progress row', async () => {
  await render(planItem({ kind: 'ideation' }));
  expect(host.querySelector('[data-plan-toggle]')).toBeNull();
  expect(host.querySelector('[data-plan-kind]')?.textContent).toBe('Ideation');
});
