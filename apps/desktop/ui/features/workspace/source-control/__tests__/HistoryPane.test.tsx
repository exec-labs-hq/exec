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
  const found = [...host.querySelectorAll('button')].find((node) => {
    const label = node.textContent?.trim() ?? '';
    return label === text || label.startsWith(`${text} `) || node.getAttribute('aria-label') === text;
  });
  if (!found) throw new Error(`Missing button ${text}`);
  return found;
}
function disclosure(title: string): { header: HTMLButtonElement; panel: HTMLElement } {
  const header = [...host.querySelectorAll<HTMLButtonElement>('section > button[aria-expanded]')].find((node) =>
    node.textContent?.trim().startsWith(title),
  );
  if (!header) throw new Error(`Missing disclosure ${title}`);
  const panel = host.querySelector<HTMLElement>(`#${CSS.escape(header.getAttribute('aria-controls')!)}`)!;
  return { header, panel };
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
  const firstCommitButtons = [...host.querySelectorAll('ol li > button')].filter((node) =>
    node.textContent?.startsWith('First commit'),
  );
  expect(firstCommitButtons).toHaveLength(1);
  expect(firstCommitButtons[0]!.getAttribute('title')).toBeNull();
  await act(async () => button('Second commit').click());
  expect(api.patch).toHaveBeenCalledWith('/repo', second.oid);
  expect(host.textContent).toContain('-old');
  // Rows are flat: no graph dots or middle-dot separators, and no <details> elements.
  expect(host.textContent).not.toContain('·');
  expect(host.querySelector('ol .rounded-full')).toBeNull();
  expect(host.querySelectorAll('details')).toHaveLength(0);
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
  const compareSection = disclosure('Compare with a branch');
  await act(async () => {
    const input = compareSection.panel.querySelector('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'origin/main');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button('Compare committed changes').click());
  expect(api.compare).toHaveBeenCalledWith('/repo', 'origin/main');
  await act(async () => button('src/app.ts').click());
  expect(api.patch).toHaveBeenCalledWith('/repo', 'c'.repeat(40), 'src/app.ts', 'd'.repeat(40));
});

test('sections open independently so several can stay open at once', async () => {
  await act(async () =>
    root.render(<HistoryPane rootPath="/repo" snapshot={gitSnapshot} busy={false} run={vi.fn()} />),
  );
  expect(disclosure('Commits').header.getAttribute('aria-expanded')).toBe('true');
  expect(disclosure('Branches').header.getAttribute('aria-expanded')).toBe('false');

  await act(async () => disclosure('Branches').header.click());
  expect(disclosure('Branches').header.getAttribute('aria-expanded')).toBe('true');
  expect(disclosure('Commits').header.getAttribute('aria-expanded')).toBe('true');

  await act(async () => disclosure('Manage current branch').header.click());
  expect(disclosure('Manage current branch').header.getAttribute('aria-expanded')).toBe('true');
  expect(disclosure('Branches').header.getAttribute('aria-expanded')).toBe('true');

  await act(async () => disclosure('Branches').header.click());
  expect(disclosure('Branches').header.getAttribute('aria-expanded')).toBe('false');
  expect(disclosure('Commits').header.getAttribute('aria-expanded')).toBe('true');
});

test('badges actual HEAD across Current and All branches, mounts inline patch with aria-controls, and avoids double bottom border', async () => {
  const aheadOnMain = {
    oid: 'c'.repeat(40),
    parents: [first.oid],
    subject: 'Main ahead',
    author: 'B Person',
    date: '2026-11-19',
  };
  api.history
    .mockReset()
    .mockResolvedValueOnce({ commits: [first], hasMore: false, head: gitSnapshot.head })
    .mockResolvedValueOnce({ commits: [aheadOnMain, first], hasMore: false, head: gitSnapshot.head });

  await act(async () =>
    root.render(<HistoryPane rootPath="/repo" snapshot={gitSnapshot} busy={false} run={vi.fn()} />),
  );

  const list = host.querySelector('ol')!;
  expect(list.classList.contains('border-t')).toBe(true);
  expect(list.classList.contains('border-y')).toBe(false);
  expect(list.classList.contains('border-b')).toBe(false);

  const radios = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  expect(radios).toHaveLength(2);
  for (const radio of radios) {
    expect(radio.className).toContain('focus-visible:ring-1');
    expect(radio.className).toContain('focus-visible:ring-ring');
  }

  const currentHeadButton = host.querySelector<HTMLButtonElement>('ol li > button')!;
  expect(currentHeadButton.className).toContain('interactive-surface');
  expect(currentHeadButton.className).toContain('focus-visible:ring-2');
  expect(currentHeadButton.className).toContain('focus-visible:ring-inset');
  expect(currentHeadButton.textContent).not.toContain('First commitHEAD');
  expect(currentHeadButton.textContent).toMatch(/^First commit HEAD - A Person - a{7} - /);

  await act(async () => button('All branches').click());
  const items = [...host.querySelectorAll('ol > li')];
  expect(items).toHaveLength(2);
  expect(items[0]!.querySelector('button')!.textContent).not.toContain('HEAD');
  expect(items[0]!.querySelector('button')!.textContent).toMatch(/^Main ahead - B Person - c{7} - /);
  expect(items[1]!.querySelector('button')!.textContent).toContain('First commit HEAD - A Person - aaaaaaa - ');

  const targetButton = items[1]!.querySelector<HTMLButtonElement>('button')!;
  expect(targetButton.getAttribute('aria-expanded')).toBe('false');
  expect(targetButton.getAttribute('aria-controls')).toBeNull();

  await act(async () => targetButton.click());
  expect(targetButton.getAttribute('aria-expanded')).toBe('true');
  const patchId = targetButton.getAttribute('aria-controls');
  expect(patchId).toBeTruthy();
  const inlinePatch = items[1]!.querySelector(`#${CSS.escape(patchId!)}`);
  expect(inlinePatch).not.toBeNull();
  expect(inlinePatch!.textContent).toContain('-old');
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
