import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { ReviewReport, WorkspaceReviews } from '../../model/review-report.js';
import { WorkspaceReviewSection } from '../WorkspaceReviewSection.js';

const list = vi.hoisted(() => vi.fn<(repositoryId: string, threadId: string) => Promise<WorkspaceReviews>>());
vi.mock('../../api/reports.js', () => ({ reviewWorkspaceList: list, reviewPlanList: vi.fn() }));

let host: HTMLDivElement;
let root: Root;

function report(overrides: Partial<ReviewReport> = {}): ReviewReport {
  return {
    file: '20261003-143015-ab12.md', id: '20261003-143015-ab12', revision: 'r1', invalidReason: null,
    planFolder: null, reviewer: 'Codex / GPT-5 / High', reviewedAt: '2026-10-03T14:30:15Z',
    summary: 'One open finding.', openCount: 1,
    findings: [
      { id: 'R1', severity: 'high', title: 'Token never expires', resolved: false, path: 'src/session.ts', line: 42 },
      { id: 'R2', severity: 'low', title: 'Unused import', resolved: true, path: null, line: null },
    ],
    ...overrides,
  };
}

async function render(onOpenPath: (path: string) => Promise<boolean>): Promise<void> {
  await act(async () => {
    root.render(<WorkspaceReviewSection repositoryId="repo-1" threadId="thread-1" onOpenPath={onOpenPath} />);
  });
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-04T14:30:15Z'));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  list.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

test('nothing shows until the workspace has a review', async () => {
  list.mockResolvedValue({ planFolder: null, reports: [] });

  await render(vi.fn());

  expect(list).toHaveBeenCalledWith('repo-1', 'thread-1');
  expect(host.querySelector('[data-workspace-review]')).toBeNull();
});

test('review headings stay quiet while report navigation keeps its hover feedback', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  list.mockResolvedValue({ planFolder: null, reports: [report(), report({ id: 'older', file: 'older.md' })] });
  await render(vi.fn());
  const headings = [...host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')];
  expect(headings).toHaveLength(2);
  for (const heading of headings) {
    expect(heading.classList.contains('interactive-surface')).toBe(false);
    expect(heading.classList.contains('hover:text-foreground')).toBe(false);
    expect(heading.classList.contains('focus-visible:ring-2')).toBe(true);
  }
  await act(async () => headings[1]!.click());
  expect(host.querySelector('[data-earlier-review]')?.classList.contains('interactive-surface')).toBe(true);
});

test('the newest review shows its open count and opens a finding or the report file', async () => {
  list.mockResolvedValue({ planFolder: null, reports: [report(), report({ id: 'older', file: 'older.md' })] });
  const onOpenPath = vi.fn().mockResolvedValue(true);

  await render(onOpenPath);

  expect(host.querySelector('[data-review-status]')?.textContent).toBe('1 open finding');
  expect(host.querySelectorAll('[data-review-report]')).toHaveLength(1);
  const rows = Array.from(host.querySelectorAll('[data-review-finding]'));
  expect(rows.map((row) => row.getAttribute('data-review-finding'))).toEqual(['R1', 'R2']);
  expect(rows[1]!.tagName).toBe('DIV');
  await act(async () => (rows[0] as HTMLButtonElement).click());
  await act(async () => (host.querySelector('button[aria-label="Open review file"]') as HTMLButtonElement).click());
  expect(onOpenPath.mock.calls).toEqual([['src/session.ts'], ['.exec/reviews/20261003-143015-ab12.md']]);
});

test('a file that is gone says so, and a broken report says what to fix', async () => {
  list.mockResolvedValue({
    planFolder: null,
    reports: [report({ invalidReason: 'The id does not match the file name (line 3)', findings: [], openCount: 0 })],
  });
  await render(vi.fn().mockResolvedValue(false));

  expect(host.querySelector('[data-review-status]')?.textContent).toBe('Needs a fix');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast]')?.textContent)
    .toContain('20261003-143015-ab12.md has a problem.');
  expect(document.body.querySelector('[data-exec-standalone-toast]')?.textContent)
    .toContain('The id does not match the file name (line 3).');
  await act(async () => (host.querySelector('button[aria-label="Open review file"]') as HTMLButtonElement).click());
  expect(host.querySelector('[role="status"]')?.textContent).toBe('That file is no longer in this workspace.');
});

const many = (count: number): ReviewReport[] => Array.from({ length: count }, (_, n) => report({
  id: `id${n}`, file: `id${n}.md`, reviewer: 'Claude Code / Opus 4', openCount: n === 0 ? 1 : 2,
}));
const toggle = () => host.querySelector<HTMLButtonElement>('[data-earlier-toggle]');

test('one report has no earlier-reviews toggle', async () => {
  list.mockResolvedValue({ planFolder: null, reports: many(1) });
  await render(vi.fn());
  expect(host.querySelector('[data-earlier-reviews]')).toBeNull();
});

test('older reports sit behind a collapsed toggle in the same scroll area and open their file', async () => {
  list.mockResolvedValue({ planFolder: null, reports: many(3) });
  const onOpenPath = vi.fn().mockResolvedValue(true);
  await render(onOpenPath);

  expect(toggle()?.textContent).toBe('2 earlier reviews');
  expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('[data-earlier-review]')).toBeNull();
  expect(host.querySelector('[data-review-scroll]')?.contains(toggle())).toBe(true);

  await act(async () => toggle()!.click());
  const rows = [...host.querySelectorAll<HTMLButtonElement>('[data-earlier-review]')];
  expect(rows.map((row) => row.getAttribute('data-earlier-review'))).toEqual(['id1', 'id2']);
  expect(rows[0]?.textContent).toMatch(/ago · Claude Code \/ Opus 4 · 2 open$/);
  await act(async () => rows[1]!.click());
  expect(onOpenPath).toHaveBeenLastCalledWith('.exec/reviews/id2.md');
  expect(host.querySelector('[data-review-cap]')).toBeNull();
});

test('singular label, and the cap note appears only at 20 reports', async () => {
  list.mockResolvedValue({ planFolder: null, reports: many(2) });
  await render(vi.fn());
  expect(toggle()?.textContent).toBe('1 earlier review');

  list.mockResolvedValue({ planFolder: null, reports: many(20) });
  await act(async () => { root.unmount(); });
  root = createRoot(host);
  await render(vi.fn());
  await act(async () => toggle()!.click());
  expect(host.querySelector('[data-review-cap]')?.textContent).toBe('Showing the 20 newest');
});

test('50 findings scroll inside the capped area instead of growing the panel', async () => {
  const findings = Array.from({ length: 50 }, (_, n) => ({
    id: `R${n + 1}`, severity: 'low' as const, title: `Finding ${n + 1}`, resolved: false, path: null, line: null,
  }));
  list.mockResolvedValue({ planFolder: null, reports: [report({ findings, openCount: 50 })] });
  await render(vi.fn());

  const scroller = host.querySelector<HTMLElement>('[data-review-scroll]')!;
  expect(scroller.className).toContain('max-h-[min(18rem,40vh)]');
  expect(scroller.className).toContain('overflow-y-auto');
  expect(scroller.querySelectorAll('[data-review-finding]')).toHaveLength(50);
  expect(host.querySelector('[data-review-status]')?.textContent).toBe('50 open findings');
});
