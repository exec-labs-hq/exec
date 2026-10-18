import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { MarkdownLinkProvider, MarkdownPreview } from '../MarkdownPreview.js';

const external = vi.hoisted(() => vi.fn());
vi.mock('../../../../../platform/tauri/window.js', () => ({ openExternalUrl: external }));

const render = async (onOpenLink?: (href: string) => void) => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<MarkdownPreview onOpenLink={onOpenLink}
    content={'[Docs](https://example.com/a) and <https://example.org> and [Mail](mailto:a@b.co)'} />));
  return { host, done: async () => { await act(async () => root.unmount()); host.remove(); } };
};
const click = (host: HTMLElement, text: string) => act(async () => {
  [...host.querySelectorAll('a')].find((link) => link.textContent === text)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
});

test('web links open in the built-in browser and mail stays with the system', async () => {
  const open = vi.fn();
  const { host, done } = await render(open);
  try {
    await click(host, 'Docs');
    await click(host, 'https://example.org');
    expect(open.mock.calls).toEqual([['https://example.com/a'], ['https://example.org']]);
    expect(external).not.toHaveBeenCalled();
    await click(host, 'Mail');
    expect(external).toHaveBeenCalledWith('mailto:a@b.co');
  } finally { await done(); }
});

test('without a browser port a link still opens externally', async () => {
  external.mockClear();
  const { host, done } = await render();
  try {
    await click(host, 'Docs');
    expect(external).toHaveBeenCalledWith('https://example.com/a');
  } finally { await done(); }
});

test('MarkdownLinkProvider routes links to the built-in browser when onOpenLink prop is omitted', async () => {
  external.mockClear();
  const open = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <MarkdownLinkProvider value={open}>
      <MarkdownPreview content="[Docs](https://example.com/a) and [Mail](mailto:a@b.co)" />
    </MarkdownLinkProvider>,
  ));
  try {
    await click(host, 'Docs');
    expect(open).toHaveBeenCalledWith('https://example.com/a');
    expect(external).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
