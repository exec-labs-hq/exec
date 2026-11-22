import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { HistoryPane } from '../components/HistoryPane.js';
import { gitSnapshot } from './fixtures.js';

const api = vi.hoisted(() => ({ history: vi.fn(), compare: vi.fn(), patch: vi.fn() }));
vi.mock('../../../../platform/tauri/git/source-control.js', () => ({
  getGitWorkspaceHistory: api.history,
  getGitWorkspaceComparison: api.compare,
  getGitWorkspaceCommitDiff: api.patch,
}));
let host: HTMLDivElement;
let root: Root;
const first = { oid: 'a'.repeat(40), parents: [], subject: 'First commit', author: 'A Person', date: '2026-11-18' };
const second = { ...first, oid: 'b'.repeat(40), parents: [first.oid], subject: 'Second commit' };
function button(text: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find((node) => node.textContent?.trim() === text);
  if (!found) throw new Error(`Missing button ${text}`);
  return found;
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  api.history.mockReset().mockResolvedValue({ commits: [first], hasMore: true, head: gitSnapshot.head });
  api.compare.mockReset();
  api.patch.mockReset().mockResolvedValue('@@ -1 +1 @@\n-old\n+new');
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('pages commit history against one pinned HEAD and opens actual commit patches', async () => {
  await act(async () =>
    root.render(<HistoryPane rootPath="/repo" snapshot={gitSnapshot} busy={false} run={vi.fn()} />),
  );
  expect(api.history).toHaveBeenCalledWith('/repo', {
    skip: 0,
    limit: 30,
    allRefs: false,
    expectedHead: gitSnapshot.head,
  });
  api.history.mockResolvedValueOnce({ commits: [first, second], hasMore: false, head: gitSnapshot.head });
  await act(async () => button('Load older commits').click());
  expect(api.history).toHaveBeenLastCalledWith('/repo', {
    skip: 1,
    limit: 30,
    allRefs: false,
    expectedHead: gitSnapshot.head,
  });
  expect([...host.querySelectorAll('button')].filter((node) => node.textContent === 'First commit')).toHaveLength(1);
  await act(async () => button('Second commit').click());
  expect(api.patch).toHaveBeenCalledWith('/repo', second.oid);
  expect(host.textContent).toContain('-old');
});

test('opens a comparison patch using immutable merge-base and head commits', async () => {
  api.compare.mockResolvedValue({
    baseOid: 'b'.repeat(40),
    headOid: 'c'.repeat(40),
    mergeBase: 'd'.repeat(40),
    files: [{ path: 'src/app.ts', status: 'M', additions: 1, deletions: 1 }],
  });
  await act(async () =>
    root.render(<HistoryPane rootPath="/repo" snapshot={gitSnapshot} busy={false} run={vi.fn()} />),
  );
  const details = [...host.querySelectorAll('details')].find(
    (node) => node.querySelector('summary')?.textContent === 'Compare with a branch',
  )!;
  await act(async () => {
    const input = details.querySelector('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'origin/main');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button('Compare committed changes').click());
  expect(api.compare).toHaveBeenCalledWith('/repo', 'origin/main');
  await act(async () => button('src/app.ts').click());
  expect(api.patch).toHaveBeenCalledWith('/repo', 'c'.repeat(40), 'src/app.ts', 'd'.repeat(40));
});

test('collapses the previously open section whenever another section is opened', async () => {
  await act(async () =>
    root.render(<HistoryPane rootPath="/repo" snapshot={gitSnapshot} busy={false} run={vi.fn()} />),
  );
  const findSection = (title: string) =>
    [...host.querySelectorAll('details')].find((node) =>
      node.querySelector('summary')?.textContent?.startsWith(title),
    )!;

  expect(findSection('Commits').open).toBe(true);
  expect(findSection('Branches').open).toBe(false);

  await act(async () => findSection('Branches').querySelector('summary')!.click());
  expect(findSection('Branches').open).toBe(true);
  expect(findSection('Commits').open).toBe(false);

  await act(async () => findSection('Manage current branch').querySelector('summary')!.click());
  expect(findSection('Manage current branch').open).toBe(true);
  expect(findSection('Branches').open).toBe(false);
});

test(
  'stops offering older commits once history reaches the 10,000-skip ceiling',
  async () => {
    const many = Array.from({ length: 10_001 }, (_, index) => ({
      ...first,
      oid: index.toString(16).padStart(40, '0'),
    }));
    api.history.mockResolvedValue({ commits: many, hasMore: true, head: gitSnapshot.head });
    await act(async () =>
      root.render(<HistoryPane rootPath="/repo" snapshot={gitSnapshot} busy={false} run={vi.fn()} />),
    );
    const buttons = host.querySelectorAll('button');
    expect(buttons.length).toBeGreaterThan(10_000);
    expect(buttons[buttons.length - 1]?.textContent).not.toContain('Load older commits');
    await act(async () => root.render(null));
  },
  120_000,
);
