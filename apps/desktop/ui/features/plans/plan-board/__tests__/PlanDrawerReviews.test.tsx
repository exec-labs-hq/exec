import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { planFile, planItem } from '../../__tests__/plan-fixtures.js';
import type { PlanBoardItem } from '../../model/plan-board.js';

const mocks = vi.hoisted(() => ({ planFileRead: vi.fn() }));
vi.mock('../../api/plans.js', () => mocks);
const reviewApi = vi.hoisted(() => ({ reviewPlanList: vi.fn(), reviewWorkspaceList: vi.fn() }));
vi.mock('../../../reviews/api/reports.js', () => reviewApi);
vi.mock('../../../workspace/public.js', () => ({
  MarkdownPreview: ({ content }: { content: string }) => <pre data-markdown>{content}</pre>,
}));

import { PlanDrawer } from '../PlanDrawer.js';
import { PlanWorkspaceOpenError } from '../../workspace/useOpenPlanInWorkspace.js';

let host: HTMLDivElement;
let root: Root;
const onClose = vi.fn();
const onOpenChat = vi.fn();
const onTabChange = vi.fn();
const onOpenPlanFile = vi.fn();

function plan(overrides: Partial<PlanBoardItem> = {}): PlanBoardItem {
  return planItem({
    files: [
      planFile(),
      planFile({ name: 'technical-prd-01-port.md', label: 'Tech PRD 1', topic: 'Port', kind: 'technical-prd' }),
      planFile({ name: 'request.md', label: 'Request', kind: 'request', status: null }),
    ],
    ...overrides,
  });
}

async function render(tab = 'overview', item = plan()): Promise<void> {
  await act(async () => {
    root.render(
      <PlanDrawer repositoryId="repo_1" item={item} tab={tab} onTabChange={onTabChange} onClose={onClose} onOpenChat={onOpenChat} onOpenPlanFile={onOpenPlanFile} />,
    );
  });
}

const tabs = () => [...document.querySelectorAll<HTMLElement>('[role="tab"]')];
const text = () => document.body.textContent ?? '';
const button = (label: string) => [...document.querySelectorAll('button')]
  .find((node) => node.textContent === label || node.getAttribute('aria-label') === label) as HTMLButtonElement | undefined;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  onOpenPlanFile.mockResolvedValue(undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test('a reviewed plan gets a Reviews tab that lists its reviews, newest first, without Open in editor', async () => {
  const review = (id: string, openCount: number) => ({
    file: `${id}.md`, id, revision: 'r', invalidReason: null, planFolder: 'EXE-42-port-config',
    reviewer: 'Codex / GPT-5 / High', reviewedAt: '2026-10-03T14:30:15Z', summary: `Summary ${id}`, openCount,
    findings: [{ id: 'R1', severity: 'high' as const, title: 'Token never expires', resolved: openCount === 0, path: null, line: null }],
  });
  reviewApi.reviewPlanList.mockResolvedValue([review('20261003-090000-bbbb', 1), review('20261002-090000-aaaa', 0)]);

  await render('overview');
  expect(tabs().map((tab) => tab.textContent)).not.toContain('Reviews');

  const reviewed = plan({ latestReview: { id: '20261003-090000-bbbb', reviewedAt: '2026-10-02T14:05:00Z', openCount: 1, totalCount: 1 } });
  await render('reviews', reviewed);

  expect(tabs().at(-1)?.textContent).toBe('Reviews1');
  expect(reviewApi.reviewPlanList).toHaveBeenCalledWith('repo_1', 'EXE-42-port-config');
  expect([...document.querySelectorAll('[data-review-report]')].map((node) => node.getAttribute('data-review-report')))
    .toEqual(['20261003-090000-bbbb']);
  expect([...document.querySelectorAll('[data-earlier-review]')].map((node) => node.getAttribute('data-earlier-review')))
    .toEqual(['20261002-090000-aaaa']);
  expect(text()).toContain('Latest review');
  expect(button('Open in editor')).toBeUndefined();
});

test('the section tab bar supports ArrowDown and ArrowUp, and Reviews shows its open count', async () => {
  const reviewed = plan({ latestReview: { id: 'r', reviewedAt: '2026-10-02T14:05:00Z', openCount: 3, totalCount: 4 } });
  await render('overview', reviewed);
  const rail = document.querySelector('[role="tablist"]')!;
  expect(rail.getAttribute('aria-orientation')).toBe('horizontal');
  expect(tabs().map((tab) => tab.textContent)).toEqual(['Overview', 'Plan', 'Tech PRD 1', 'Request', 'Reviews3']);
  expect(tabs().at(-1)?.querySelector('[aria-label="3 open"]')).not.toBeNull();

  const press = async (key: string) => act(async () => {
    tabs()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
  await press('ArrowDown');
  expect(onTabChange).toHaveBeenLastCalledWith('plan.md');
  await press('ArrowUp');
  expect(onTabChange).toHaveBeenLastCalledWith('reviews');
});

test('a review with no open findings shows no count', async () => {
  await render('overview', plan({ latestReview: { id: 'r', reviewedAt: '2026-10-02T14:05:00Z', openCount: 0, totalCount: 2 } }));
  expect(tabs().at(-1)?.textContent).toBe('Reviews');
});

test('older reviews are one-line rows that expand in place, and the cap is noted', async () => {
  const review = (n: number) => ({
    file: `r${n}.md`, id: `r${n}`, revision: 'r', invalidReason: null, planFolder: 'EXE-42-port-config',
    reviewer: 'Claude Code / Opus 4', reviewedAt: '2026-10-03T14:30:15Z', summary: `Summary ${n}`, openCount: 1,
    findings: [{ id: 'R1', severity: 'high' as const, title: `Finding ${n}`, resolved: false, path: null, line: null }],
  });
  reviewApi.reviewPlanList.mockResolvedValue(Array.from({ length: 20 }, (_, n) => review(n)));
  await render('reviews', plan({ latestReview: { id: 'r0', reviewedAt: '2026-10-02T14:05:00Z', openCount: 1, totalCount: 1 } }));

  expect(document.querySelectorAll('[data-review-report]')).toHaveLength(1);
  const rows = [...document.querySelectorAll<HTMLElement>('[data-earlier-review]')];
  expect(rows).toHaveLength(19);
  expect(rows[0]?.textContent).toContain('Claude Code / Opus 4 · 1 open');
  expect(document.querySelectorAll('[data-review-finding]')).toHaveLength(1);
  await act(async () => { rows[0]!.querySelector('button')!.click(); });
  expect(rows[0]!.querySelector('button')!.getAttribute('aria-expanded')).toBe('true');
  expect(document.querySelectorAll('[data-review-finding]')).toHaveLength(2);
  expect(rows[0]?.textContent).toContain('Summary 1');
  expect(text()).toContain('Showing the 20 newest');
});

test('each review opens its own file in the editor, disables open actions while opening, and says why when it cannot', async () => {
  const review = (n: number) => ({
    file: `r${n}.md`, id: `r${n}`, revision: 'r', invalidReason: null, planFolder: 'EXE-42-port-config',
    reviewer: 'Claude Code / Opus 4', reviewedAt: '2026-10-03T14:30:15Z', summary: `Summary ${n}`, openCount: 0, findings: [],
  });
  reviewApi.reviewPlanList.mockResolvedValue([review(0), review(1)]);
  await render('reviews', plan({ latestReview: { id: 'r0', reviewedAt: '2026-10-02T14:05:00Z', openCount: 0, totalCount: 0 } }));

  let resolveOpen!: () => void;
  onOpenPlanFile.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveOpen = resolve; }));

  const actions = () => [...document.querySelectorAll<HTMLButtonElement>('button[aria-label="Open review in editor"]')];
  expect(actions()).toHaveLength(2);
  await act(async () => { actions()[1]!.click(); });
  expect(onOpenPlanFile).toHaveBeenLastCalledWith({ threadId: 'thread_1', reviewFile: 'r1.md' });
  expect(actions().map((action) => action.disabled)).toEqual([true, true]);

  await act(async () => { resolveOpen(); });
  expect(actions().map((action) => action.disabled)).toEqual([false, false]);

  onOpenPlanFile.mockRejectedValueOnce(new PlanWorkspaceOpenError('That review is not in this plan\'s workspace.'));
  await act(async () => { actions()[0]!.click(); });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast]')?.textContent).toContain('That review is not in this plan\'s workspace.');
});

test('reviews cannot be opened when no chat on this machine holds the plan', async () => {
  reviewApi.reviewPlanList.mockResolvedValue([]);
  await render('reviews', plan({ workspaceThreadId: null, latestReview: { id: 'r0', reviewedAt: '2026-10-02T14:05:00Z', openCount: 0, totalCount: 0 } }));
  expect(document.querySelector('button[aria-label="Open review in editor"]')).toBeNull();
});
