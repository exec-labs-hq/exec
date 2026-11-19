import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PullRequestPicker } from '../components/PullRequestPicker.js';
const get = vi.hoisted(() => vi.fn());
vi.mock('../../../../platform/tauri/git/pull-requests.js', () => ({ getPullRequestCatalog: get }));
let host: HTMLDivElement;
let root: Root;
const select = vi.fn();
function Harness({ identity = 'repo-key' }: { identity?: string | null }) {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <PullRequestPicker
      rootPath="/repo"
      repositoryKey={identity}
      currentNumber={12}
      triggerRef={trigger}
      disabled={false}
      onSelect={select}
    />
  );
}
const trigger = () => host.querySelector<HTMLButtonElement>('[aria-label="Open another pull request"]')!;
async function search(value: string) {
  await act(async () => {
    const input = document.querySelector<HTMLInputElement>('[placeholder="Search pull requests or #number"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  select.mockClear();
  get
    .mockReset()
    .mockResolvedValue({
      items: [
        {
          number: 12,
          title: 'Fix navigation',
          state: 'OPEN',
          isDraft: false,
          headRefName: 'feature/ui',
          baseRefName: 'main',
          url: 'https://github.com/example/project/pull/12',
        },
      ],
      pageInfo: { hasNextPage: false, endCursor: null },
    });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('a real popover loads on open, searches loaded rows and opens an exact number with Enter', async () => {
  await act(async () => root.render(<Harness />));
  expect(get).not.toHaveBeenCalled();
  await act(async () => trigger().click());
  expect(get).toHaveBeenCalledWith('/repo', 'repo-key', null);
  expect(trigger().getAttribute('aria-expanded')).toBe('true');
  expect(document.body.textContent).toContain('Fix navigation');
  await search('#126');
  expect(document.body.textContent).not.toContain('Fix navigation');
  await act(async () =>
    document
      .querySelector<HTMLInputElement>('[placeholder="Search pull requests or #number"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  expect(select).toHaveBeenCalledWith(126);
  expect(trigger().getAttribute('aria-expanded')).toBe('false');
});

test('manual lookup remains available without identity, and Escape closes the picker', async () => {
  await act(async () => root.render(<Harness identity={null} />));
  await act(async () => trigger().click());
  expect(get).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('Enter a pull request number to open it.');
  expect(document.body.textContent).not.toContain('No open pull requests.');
  await search('#9');
  await act(async () =>
    document
      .querySelector<HTMLInputElement>('[placeholder="Search pull requests or #number"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(trigger().getAttribute('aria-expanded')).toBe('false');
  expect(select).not.toHaveBeenCalled();
});
