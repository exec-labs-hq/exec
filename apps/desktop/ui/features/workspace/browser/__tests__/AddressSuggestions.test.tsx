import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const suggest = vi.hoisted(() => vi.fn());
vi.mock('../../../../platform/tauri/browser-data.js', () => ({ browserHistorySuggest: suggest }));

import { BrowserChrome } from '../components/BrowserChrome.js';
import { profileController } from './profileFixtures.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  suggest.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

function type(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

test('typed text shows history matches, and arrow + Enter opens the highlighted one', async () => {
  suggest.mockResolvedValue([
    { url: 'https://github.com/', title: 'GitHub', visitCount: 4, lastVisitMs: 2 },
    { url: 'https://gitlab.com/', title: 'GitLab', visitCount: 1, lastVisitMs: 1 },
  ]);
  const onNavigate = vi.fn();
  await act(async () => {
    root.render(
      <BrowserChrome
        state={{ url: 'https://www.google.com/', title: '', loading: false, canGoBack: false, canGoForward: false }}
        onNavigate={onNavigate}
        onBack={vi.fn()}
        onForward={vi.fn()}
        onReload={vi.fn()}
        inspectorActive={false}
        onToggleInspector={vi.fn()}
        onOpenDevTools={vi.fn()}
        onOpenSettings={vi.fn()}
        viewportPreset="responsive"
        onSelectViewportPreset={vi.fn()}
        profiles={profileController()}
      />,
    );
  });
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Address"]')!;

  await act(async () => input.focus());
  await act(async () => type(input, 'git'));
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });

  expect(suggest).toHaveBeenCalledWith('git');
  expect(host.querySelectorAll('[role="option"]')).toHaveLength(2);

  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
  await act(async () => input.form!.requestSubmit());

  expect(onNavigate).toHaveBeenCalledWith('https://gitlab.com/');
  expect(host.querySelector('[role="listbox"]')).toBeNull();
});
