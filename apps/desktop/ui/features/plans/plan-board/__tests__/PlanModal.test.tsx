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

import { PlanModal } from '../PlanModal.js';

let host: HTMLDivElement;
let root: Root;
const onClose = vi.fn();
const onOpenChat = vi.fn();
const onTabChange = vi.fn();
const onOpenPlanFile = vi.fn();

const PLAN_TEXT = '---\nexec: plan/v1\nid: EXE-42\nkind: feature\nstatus: planned\ntitle: T\nsummary: S\nupdated: 2026-10-02T14:02:00Z\n---\n\n> Human approval required. Not approved yet.\n\n# Plan: X\n';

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
      <PlanModal repositoryId="repo_1" item={item} tab={tab} onTabChange={onTabChange} onClose={onClose} onOpenChat={onOpenChat} onOpenPlanFile={onOpenPlanFile} />,
    );
  });
}

const tabs = () => [...document.querySelectorAll<HTMLElement>('[role="tab"]')];
const text = () => document.body.textContent ?? '';
const button = (label: string) => [...document.querySelectorAll('button')]
  .find((node) => node.textContent === label || node.getAttribute('aria-label') === label) as HTMLButtonElement | undefined;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.planFileRead.mockResolvedValue(PLAN_TEXT);
  onOpenPlanFile.mockResolvedValue(undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

test('opens on this plan\'s overview only, focused on the quiet content region, with no file read', async () => {
  await render();

  expect(tabs().map((tab) => tab.textContent)).toEqual(['Overview', 'Plan', 'Tech PRD 1', 'Request']);
  expect(tabs()[0]?.getAttribute('aria-selected')).toBe('true');
  // The dialog's initial focus is the scroll region, never a tooltip button or a tab.
  expect(document.querySelectorAll('[autofocus]')).toHaveLength(1);
  expect(document.querySelector('[autofocus]')?.getAttribute('role')).toBeNull();
  expect(document.querySelector('[autofocus]')?.contains(document.querySelector('[role="tabpanel"]'))).toBe(true);
  expect([...document.querySelectorAll('[role="tabpanel"] h2')].map((heading) => heading.textContent)).toEqual([]);
  expect(document.querySelector('[data-plan-row]')).toBeNull();
  expect(mocks.planFileRead).not.toHaveBeenCalled();
});

test('the title is the plan title and the subtitle carries id, kind, and state', async () => {
  await render();

  expect(text()).toContain('Websocket port follows the dev server port');
  expect(text()).toContain('EXE-42 · Feature · Awaiting approval');
  expect(text()).toContain('Reply "approved" in chat to start building.');
});

test('a file tab renders the Markdown with the machine header hidden', async () => {
  await render('plan.md');

  expect(mocks.planFileRead).toHaveBeenCalledWith('repo_1', 'EXE-42-port-config', 'plan.md');
  expect(document.querySelector('[data-markdown]')?.textContent).toBe('# Plan: X\n');
});

test('shows the original Markdown in the Request tab, including checklist examples', async () => {
  const request = '# Request\n\n```markdown\n<!-- exec-checklist:v1 agent-managed -->\n- [ ] C1 Keep this example\n```\n';
  mocks.planFileRead.mockResolvedValueOnce(request);

  await render('request.md');

  expect(document.querySelector('[data-markdown]')?.textContent).toBe(request);
});

test('a changed file revision reloads the open file in place', async () => {
  await render('plan.md');
  mocks.planFileRead.mockResolvedValueOnce('# Plan: Y\n');

  await render('plan.md', plan({ files: [planFile({ revision: 'r2' })] }));

  expect(mocks.planFileRead).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[data-markdown]')?.textContent).toBe('# Plan: Y\n');
});

test('arrow keys, Home, and End move between tabs and focus follows', async () => {
  await render();
  const first = tabs()[0]!;
  const press = async (key: string) => act(async () => {
    first.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });

  await press('ArrowRight');
  expect(onTabChange).toHaveBeenLastCalledWith('plan.md');
  expect(document.activeElement).toBe(tabs()[1]);
  await press('ArrowLeft');
  expect(onTabChange).toHaveBeenLastCalledWith('request.md');
  await press('End');
  expect(onTabChange).toHaveBeenLastCalledWith('request.md');
  await press('Home');
  expect(onTabChange).toHaveBeenLastCalledWith('overview');
});

test('only the active tab is in the tab order', async () => {
  await render('plan.md');

  expect(tabs().map((tab) => tab.tabIndex)).toEqual([-1, 0, -1, -1]);
  expect(document.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe('plan-tab-plan.md');
});

test('Open in editor opens the active file in its workspace, or plan.md from the overview, and says why it failed', async () => {
  await render('technical-prd-01-port.md');
  await act(async () => { button('Open in editor')!.click(); });
  expect(onOpenPlanFile).toHaveBeenLastCalledWith({ threadId: 'thread_1', folder: 'EXE-42-port-config', file: 'technical-prd-01-port.md' });

  await render('overview');
  onOpenPlanFile.mockRejectedValueOnce(new Error('That plan file is no longer in its workspace.'));
  await act(async () => { button('Open in editor')!.click(); });
  expect(onOpenPlanFile).toHaveBeenLastCalledWith({ threadId: 'thread_1', folder: 'EXE-42-port-config', file: 'plan.md' });
  expect(text()).toContain('That plan file is no longer in its workspace.');
});

test('Open in editor is absent when no chat on this machine holds the plan', async () => {
  await render('overview', plan({ workspaceThreadId: null }));
  expect(button('Open in editor')).toBeUndefined();
});

test('Open chat goes to the linked chat and is absent without one', async () => {
  await render();
  await act(async () => { button('Open chat')!.click(); });
  expect(onOpenChat).toHaveBeenCalledWith('thread_1');

  await render('overview', plan({ threadId: null }));
  expect(button('Open chat')).toBeUndefined();
});

test('shows an inline error with Try again when a file cannot be read', async () => {
  mocks.planFileRead.mockRejectedValueOnce(new Error('gone')).mockResolvedValueOnce('# Back\n');
  await render('plan.md');

  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Couldn't open this file.");
  await act(async () => { button('Try again')!.click(); });
  expect(document.querySelector('[data-markdown]')?.textContent).toBe('# Back\n');
});

test('Escape closes the modal', async () => {
  await render();
  await act(async () => {
    document.querySelector('dialog')?.dispatchEvent(new Event('cancel', { cancelable: true }));
  });
  expect(onClose).toHaveBeenCalled();
});

test('falls back to the overview when the requested file no longer exists', async () => {
  await render('design-prd-01-gone.md');
  expect(tabs()[0]?.getAttribute('aria-selected')).toBe('true');
});

test('a broken plan says why instead of asking for approval', async () => {
  await render('overview', plan({ lane: 'drafting', invalidReason: 'The status is not allowed (line 5)' }));

  expect(text()).toContain('EXE-42 · Feature · Invalid header');
  expect(document.querySelector('[data-plan-invalid]')?.textContent).toBe('The status is not allowed (line 5).');
  expect(document.querySelector('[data-plan-invalid] [role="img"]')?.getAttribute('aria-label')).toBe('Invalid header');
  expect(text()).toContain('Fix the header in plan.md to move this plan.');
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

test('the left rail is a vertical list: ArrowDown and ArrowUp move, and Reviews shows its open count', async () => {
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

test('each review opens its own file in the editor, and says why when it cannot', async () => {
  const review = (n: number) => ({
    file: `r${n}.md`, id: `r${n}`, revision: 'r', invalidReason: null, planFolder: 'EXE-42-port-config',
    reviewer: 'Claude Code / Opus 4', reviewedAt: '2026-10-03T14:30:15Z', summary: `Summary ${n}`, openCount: 0, findings: [],
  });
  reviewApi.reviewPlanList.mockResolvedValue([review(0), review(1)]);
  await render('reviews', plan({ latestReview: { id: 'r0', reviewedAt: '2026-10-02T14:05:00Z', openCount: 0, totalCount: 0 } }));

  const actions = [...document.querySelectorAll<HTMLButtonElement>('button[aria-label="Open review in editor"]')];
  expect(actions).toHaveLength(2);
  await act(async () => { actions[1]!.click(); });
  expect(onOpenPlanFile).toHaveBeenLastCalledWith({ threadId: 'thread_1', reviewFile: 'r1.md' });

  onOpenPlanFile.mockRejectedValueOnce(new Error('That review is not in this plan\'s workspace.'));
  await act(async () => { actions[0]!.click(); });
  expect(document.querySelector('[data-plan-editor-error]')?.textContent).toBe('That review is not in this plan\'s workspace.');
});

test('reviews cannot be opened when no chat on this machine holds the plan', async () => {
  reviewApi.reviewPlanList.mockResolvedValue([]);
  await render('reviews', plan({ workspaceThreadId: null, latestReview: { id: 'r0', reviewedAt: '2026-10-02T14:05:00Z', openCount: 0, totalCount: 0 } }));
  expect(document.querySelector('button[aria-label="Open review in editor"]')).toBeNull();
});

test('the close action closes, and there is no footer', async () => {
  await render();
  expect(document.querySelector('.astryx-layout-footer, footer')).toBeNull();
  await act(async () => { button('Close')!.click(); });
  expect(onClose).toHaveBeenCalled();
});
