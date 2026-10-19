import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { MarkdownLinkProvider } from '../../../../workspace/public.js';
import { SkillRow } from '../SkillRow.js';
import { SkillViewer } from '../SkillViewer.js';

const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn<(url: string) => Promise<void>>(),
}));

vi.mock('../../../../../platform/tauri/window.js', () => ({
  openExternalUrl: mocks.openExternalUrl,
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.openExternalUrl.mockResolvedValue(undefined);
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('opens skill Markdown links through the native external browser adapter', async () => {
  const inheritedOpener = vi.fn();
  await act(async () => {
    root.render(
      <MarkdownLinkProvider value={inheritedOpener}>
        <SkillViewer
          target={{ kind: 'user', label: 'Example skill', body: '[Open documentation](https://exec.example/skills)' }}
          onBack={vi.fn()}
        />
      </MarkdownLinkProvider>,
    );
  });

  const link = host.querySelector<HTMLAnchorElement>('a[href="https://exec.example/skills"]');
  expect(link).not.toBeNull();
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  await act(async () => {
    link?.dispatchEvent(event);
    await Promise.resolve();
  });

  expect(event.defaultPrevented).toBe(true);
  expect(inheritedOpener).not.toHaveBeenCalled();
  expect(mocks.openExternalUrl).toHaveBeenCalledOnce();
  expect(mocks.openExternalUrl).toHaveBeenCalledWith('https://exec.example/skills');
});

test('renders unsupported skill targets as plain text', async () => {
  await act(async () => {
    root.render(
      <SkillViewer
        target={{ kind: 'user', label: 'Example skill', body: '[Do not open](file:///private/example.txt)' }}
        onBack={vi.fn()}
      />,
    );
  });

  expect(host.querySelector('a')).toBeNull();
  expect(host.textContent).toContain('Do not open');
  expect(mocks.openExternalUrl).not.toHaveBeenCalled();
});

test('constrains the Skills back button width and applies interactive-surface to the full SkillRow container', async () => {
  await act(async () => {
    root.render(
      <div>
        <SkillViewer
          target={{ kind: 'user', label: 'Example skill', body: 'Body' }}
          onBack={vi.fn()}
        />
        <SkillRow title="Review" description="Run code review" onOpen={vi.fn()} />
      </div>,
    );
  });

  const backButton = [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes('Skills'));
  expect(backButton?.classList.contains('w-fit')).toBe(true);
  expect(backButton?.classList.contains('self-start')).toBe(true);

  const rowDiv = host.querySelector('.group.interactive-surface');
  expect(rowDiv).not.toBeNull();
});
