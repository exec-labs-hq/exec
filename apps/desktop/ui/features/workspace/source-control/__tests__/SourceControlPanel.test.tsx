import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SourceControlPanel } from '../public.js';
import { gitSnapshot, deferred } from './fixtures.js';
import type { GitWorkspaceSnapshot } from '../../../../platform/tauri/git/source-control-types.js';

const api = vi.hoisted(() => ({ get: vi.fn(), run: vi.fn(), diff: vi.fn(), history: vi.fn() }));
vi.mock('../../../../platform/tauri/git/source-control.js', () => ({
  getGitWorkspace: api.get,
  runGitWorkspaceAction: api.run,
  getGitWorkspaceDiff: api.diff,
  getGitWorkspaceHistory: api.history,
}));
vi.mock('../components/PullRequestPane.js', () => ({ PullRequestPane: () => <p>Pull request panel</p> }));
let host: HTMLDivElement;
let root: Root;
const changed = vi.fn();
const props = { rootPath: '/repo', onOpenChange: vi.fn(), onReview: vi.fn(), onChanged: changed };
function button(text: string): HTMLElement {
  const nodes = [...document.querySelectorAll<HTMLElement>('button,[role="menuitem"]')];
  const found =
    nodes.find((node) => node.getAttribute('aria-label') === text || node.textContent?.trim() === text) ??
    nodes.find(
      (node) =>
        node.getAttribute('aria-label')?.startsWith(text + ' ') ||
        (node.getAttribute('role') === 'menuitem' && node.textContent?.trim().startsWith(text)),
    );
  if (!found) throw new Error(`Missing button ${text}`);
  return found;
}
async function click(text: string) {
  if (['Fetch', 'Pull'].includes(text) && !document.querySelector('[role="menu"]'))
    await act(async () => button('Repository actions').click());
  await act(async () => button(text).click());
}
async function enter(selector: string, value: string) {
  await act(async () => {
    const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  api.get.mockReset().mockResolvedValue(gitSnapshot);
  api.run.mockReset().mockResolvedValue(undefined);
  api.diff.mockReset().mockResolvedValue('diff');
  api.history.mockResolvedValue({ commits: [], hasMore: false, head: gitSnapshot.head });
  changed.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('requires a concrete second confirmation and binds mutation to the displayed revision', async () => {
  await act(async () => root.render(<SourceControlPanel {...props} />));
  await click('Discard');
  expect(api.run).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Discard unstaged edits to src/app.ts?');
  await click('Confirm discard');
  expect(api.run).toHaveBeenCalledWith('/repo', {
    kind: 'discard',
    paths: ['src/app.ts'],
    expectedRevision: 'revision-1',
  });
  expect(changed).toHaveBeenCalledOnce();
});

test('blocks staging unsaved buffers and excludes them from stage all', async () => {
  await act(async () => root.render(<SourceControlPanel {...props} unsavedPaths={['src/app.ts']} />));
  expect(host.querySelector<HTMLButtonElement>('[aria-label="Stage src/app.ts"]')?.disabled).toBe(true);
  await click('Stage all');
  expect(api.run).toHaveBeenCalledWith('/repo', expect.objectContaining({ kind: 'stage', paths: ['new.ts'] }));
  await click('Pull');
  expect(document.body.textContent).toContain('Save open files first');
  expect(api.run).toHaveBeenCalledTimes(1);
});

test('preserves commit draft after failure and across sidebar views', async () => {
  api.run.mockRejectedValue(new Error('failed'));
  await act(async () => root.render(<SourceControlPanel {...props} />));
  await enter('[aria-label="Commit message"]', 'Keep my careful message');
  await click('Commit');
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="Commit message"]')?.value).toBe(
    'Keep my careful message',
  );
  await click('History');
  await click('Changes');
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="Commit message"]')?.value).toBe(
    'Keep my careful message',
  );
  expect(document.body.textContent).toContain("Couldn't complete that action");
});

test('ignores a late repository response after the workspace root changes', async () => {
  const old = deferred<GitWorkspaceSnapshot>();
  api.get.mockReturnValueOnce(old.promise);
  await act(async () => root.render(<SourceControlPanel {...props} />));
  await act(async () => root.render(<SourceControlPanel {...props} rootPath="/other" />));
  expect(host.textContent).toContain('feature/example');
  await act(async () => old.resolve({ ...gitSnapshot, branch: 'stale-branch' }));
  expect(host.textContent).not.toContain('stale-branch');
});

test('deduplicates rapid mutations and clears discard confirmation when the revision changes', async () => {
  const pending = deferred<void>();
  api.run.mockReturnValueOnce(pending.promise);
  await act(async () => root.render(<SourceControlPanel {...props} />));
  await click('Repository actions');
  await act(async () => {
    button('Fetch').click();
    button('Fetch').click();
  });
  expect(api.run).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve());
  await click('Discard');
  api.get.mockResolvedValue({ ...gitSnapshot, revision: 'revision-2' });
  await click('Refresh');
  expect(host.querySelector('[aria-label="Confirm Discard"]')).toBeNull();
});

test('keeps conflicted files out of staged and discard controls', async () => {
  api.get.mockResolvedValue({
    ...gitSnapshot,
    files: [{ path: 'conflict.ts', indexStatus: 'U', worktreeStatus: 'U', additions: 0, deletions: 0 }],
  });
  await act(async () => root.render(<SourceControlPanel {...props} />));
  expect(host.textContent).toContain('Conflicts (1)');
  expect(host.textContent).toContain('Staged (0)');
  expect(host.textContent).not.toContain('Discard');
  expect(host.textContent).not.toContain('Unstage');
  await click('Mark resolved');
  expect(api.run).toHaveBeenCalledWith('/repo', expect.objectContaining({ kind: 'stage', paths: ['conflict.ts'] }));
});

test('fences an unknown Git outcome until an explicit refresh successfully reconciles it', async () => {
  api.run.mockRejectedValueOnce({ code: 'git_outcome_unknown' });
  await act(async () => root.render(<SourceControlPanel {...props} />));
  await click('Fetch');
  expect(button('Repository actions').hasAttribute('disabled')).toBe(true);
  expect(document.body.textContent).toContain('could not be confirmed');
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(button('Repository actions').hasAttribute('disabled')).toBe(true);
  await click('Refresh');
  expect(button('Repository actions').hasAttribute('disabled')).toBe(false);
});

test('initializes an ordinary folder only after one explicit click and then exposes local source control', async () => {
  api.get.mockResolvedValue({
    ...gitSnapshot,
    isRepository: false,
    hasRemote: false,
    branch: null,
    head: null,
    upstream: null,
    files: [],
    commits: [],
    branches: [],
  });
  const pending = deferred<void>();
  api.run.mockReturnValueOnce(pending.promise);
  await act(async () => root.render(<SourceControlPanel {...props} />));
  expect(host.textContent).toContain('Start a history for repo');
  expect(host.textContent).not.toContain('Pull request');
  expect(api.run).not.toHaveBeenCalled();
  await act(async () => {
    button('Initialize repository').click();
    button('Initialize repository').click();
  });
  expect(api.run).toHaveBeenCalledOnce();
  expect(api.run).toHaveBeenCalledWith('/repo', { kind: 'initialize', expectedRevision: 'revision-1' });
  api.get.mockResolvedValue({
    ...gitSnapshot,
    isRepository: true,
    hasRemote: false,
    branch: 'main',
    head: null,
    upstream: null,
    files: [],
    commits: [],
  });
  await act(async () => pending.resolve());
  expect(host.textContent).toContain('Local repository');
  expect(host.textContent).not.toContain('Initialize repository');
});

test('allows local commits without a remote and hides remote synchronization controls', async () => {
  api.get.mockResolvedValue({ ...gitSnapshot, hasRemote: false, upstream: null, ahead: 0, behind: 0 });
  await act(async () => root.render(<SourceControlPanel {...props} />));
  expect(host.textContent).toContain('No remote connected');
  expect([...host.querySelectorAll('button')].some((node) => node.textContent === 'Fetch')).toBe(false);
  await enter('[aria-label="Commit message"]', 'Keep the history on this computer');
  await click('Commit');
  expect(api.run).toHaveBeenCalledWith(
    '/repo',
    expect.objectContaining({ kind: 'commit', message: 'Keep the history on this computer' }),
  );
});

test('clicking a changed file opens its diff in the main central pane without rendering a sidebar diff preview', async () => {
  const onOpenChange = vi.fn();
  await act(async () => root.render(<SourceControlPanel {...props} onOpenChange={onOpenChange} />));
  await click('new.ts');
  expect(onOpenChange).toHaveBeenCalledWith({
    path: 'new.ts',
    previousPath: undefined,
    status: 'A',
    additions: 1,
    deletions: 0,
  });
  expect(api.diff).not.toHaveBeenCalled();
  expect(host.querySelector('[aria-label="Diff preview"]')).toBeNull();
});

test('an editor save re-reads Git immediately instead of waiting for the poll', async () => {
  await act(async () => root.render(<SourceControlPanel {...props} refreshSignal={0} />));
  const reads = api.get.mock.calls.length;
  await act(async () => root.render(<SourceControlPanel {...props} refreshSignal={1} />));
  expect(api.get.mock.calls.length).toBeGreaterThan(reads);
});

test('view tabs are a roving-focus tablist wired to their panels', async () => {
  await act(async () => root.render(<SourceControlPanel {...props} />));
  const tabs = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
  expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
  for (const tab of tabs) {
    const panel = document.getElementById(tab.getAttribute('aria-controls')!);
    expect(panel?.getAttribute('role')).toBe('tabpanel');
    expect(panel?.getAttribute('aria-labelledby')).toBe(tab.id);
  }
  await act(async () => {
    tabs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  });
  expect(tabs[1]!.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(tabs[1]);
});

test('a stash confirmation opens on its own line and names its stash', async () => {
  api.get.mockResolvedValue({
    ...gitSnapshot,
    stashes: [{ reference: 'stash@{0}', subject: 'WIP on feature' }],
  } satisfies GitWorkspaceSnapshot);
  await act(async () => root.render(<SourceControlPanel {...props} />));
  await act(async () => button('History').click());
  await act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>('section > button[aria-expanded]')].find((node) => node.textContent?.includes('Saved work'))?.click();
  });
  await click('Drop stash@{0}');
  expect(api.run).not.toHaveBeenCalled();
  await click('Confirm drop');
  expect(api.run).toHaveBeenCalledWith('/repo', {
    kind: 'stashDrop',
    reference: 'stash@{0}',
    expectedRevision: 'revision-1',
  });
});

test('keeps commit message textarea readOnly rather than disabled during actions so focus stays intact', async () => {
  const pending = deferred<null>();
  api.run.mockReturnValue(pending.promise);
  await act(async () => root.render(<SourceControlPanel {...props} />));
  const textarea = host.querySelector<HTMLTextAreaElement>('[aria-label="Commit message"]')!;
  textarea.focus();
  await click('Stage new.ts');
  expect(textarea.disabled).toBe(false);
  expect(textarea.readOnly).toBe(true);
  await act(async () => pending.resolve(null));
});
