import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { planFile, planItem } from '../../__tests__/plan-fixtures.js';
import type { PlanBoardItem } from '../../model/plan-board.js';

const mocks = vi.hoisted(() => ({ planFileRead: vi.fn() }));
vi.mock('../../api/plans.js', () => mocks);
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

async function render(tab = 'overview', item = plan(), key = 'drawer'): Promise<void> {
  await act(async () => root.render(
    <PlanDrawer key={key} repositoryId="repo_1" item={item} tab={tab} onTabChange={onTabChange} onClose={onClose} onOpenChat={onOpenChat} onOpenPlanFile={onOpenPlanFile} />,
  ));
}

const flushTimers = (): void => { act(() => { vi.runAllTimers(); }); };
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
  mocks.planFileRead.mockResolvedValue(PLAN_TEXT);
  onOpenPlanFile.mockResolvedValue(undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test('opens on this plan\'s overview only, focused on the quiet content region, with no file read', async () => {
  await render();

  expect(tabs().map((tab) => tab.textContent)).toEqual(['Overview', 'Plan', 'Tech PRD 1', 'Request']);
  expect(tabs()[0]?.getAttribute('aria-selected')).toBe('true');
  // The drawer's initial focus is the scroll region, never a tooltip button or a tab.
  const region = document.querySelector<HTMLElement>('[data-autofocus="true"]');
  expect(document.querySelectorAll('[data-autofocus]')).toHaveLength(1);
  expect(region?.getAttribute('role')).toBeNull();
  expect(region?.contains(document.querySelector('[role="tabpanel"]'))).toBe(true);
  flushTimers();
  expect(document.activeElement).toBe(region);
  expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe(plan().title);
  expect([...document.querySelectorAll('[role="tabpanel"] h2')].map((heading) => heading.textContent)).toEqual([]);
  expect(document.querySelector('[data-plan-row]')).toBeNull();
  expect(mocks.planFileRead).not.toHaveBeenCalled();
});

test('the title is the plan title and the subtitle carries id, kind, and state', async () => {
  await render();

  expect(text()).toContain('Websocket port follows the dev server port');
  expect(host.querySelector('[data-plan-id]')?.textContent).toBe('EXE-42');
  expect(host.querySelector('[data-plan-kind]')?.textContent).toBe('Feature');
  expect(host.querySelector('[data-plan-status]')?.textContent).toBe('Awaiting approval');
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
  onOpenPlanFile.mockRejectedValueOnce(new PlanWorkspaceOpenError('That plan file is not in this plan\'s workspace.'));
  await act(async () => { button('Open in editor')!.click(); });
  expect(onOpenPlanFile).toHaveBeenLastCalledWith({ threadId: 'thread_1', folder: 'EXE-42-port-config', file: 'plan.md' });
  expect(text()).toContain('That plan file is not in this plan\'s workspace.');

  onOpenPlanFile.mockRejectedValueOnce(new Error('EACCES: /private/worktree/plan.md'));
  await act(async () => { button('Open in editor')!.click(); });
  expect(text()).toContain("Couldn't open the file. Try again.");
  expect(text()).not.toContain('/private/worktree');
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

test('projects a toast error with Try again when a file cannot be read', async () => {
  mocks.planFileRead.mockRejectedValueOnce(new Error('gone')).mockResolvedValueOnce('# Back\n');
  await render('plan.md');

  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast] [role="alert"]')?.textContent).toContain("Couldn't open this file.");
  await act(async () => { button('Try again')!.click(); });
  expect(document.querySelector('[data-markdown]')?.textContent).toBe('# Back\n');
});

test('Escape and the scrim close the drawer once, after its exit motion', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  await render('overview', plan(), 'first');
  flushTimers();
  await act(async () => {
    document.querySelector('[role="dialog"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.querySelector<HTMLElement>('[aria-hidden="true"].absolute')!.click();
  });
  expect(onClose).not.toHaveBeenCalled();
  flushTimers();
  expect(onClose).toHaveBeenCalledTimes(1);

  await render('overview', plan(), 'second');
  flushTimers();
  await act(async () => { document.querySelector<HTMLElement>('[aria-hidden="true"].absolute')!.click(); });
  expect(onClose).toHaveBeenCalledTimes(1);
  flushTimers();
  expect(onClose).toHaveBeenCalledTimes(2);
});

test('Tab wraps inside the drawer instead of reaching the board beneath', async () => {
  await render();
  flushTimers();
  const focusable = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button:not([disabled]), [role="dialog"] [tabindex]:not([tabindex="-1"])')];
  const last = focusable.at(-1)!;
  last.focus();
  await act(async () => { last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })); });
  expect(document.activeElement).toBe(focusable[0]);
});

test('falls back to the overview when the requested file no longer exists', async () => {
  await render('design-prd-01-gone.md');
  expect(tabs()[0]?.getAttribute('aria-selected')).toBe('true');
});

test('a broken plan says why instead of asking for approval', async () => {
  await render('overview', plan({ lane: 'drafting', invalidReason: 'The status is not allowed (line 5)' }));

  expect(host.querySelector('[data-plan-status]')?.textContent).toBe('Invalid header');
  expect(document.querySelector('[data-plan-invalid]')?.textContent).toBe('The status is not allowed (line 5).');
  expect(document.querySelector('[data-plan-invalid] [role="img"]')?.getAttribute('aria-label')).toBe('Invalid header');
  expect(text()).toContain('Fix the header in plan.md to move this plan.');
});

test('the close action closes, and there is no footer', async () => {
  await render();
  expect(document.querySelector('.astryx-layout-footer, footer')).toBeNull();
  await act(async () => { button('Close')!.click(); });
  flushTimers();
  expect(onClose).toHaveBeenCalledTimes(1);
});
