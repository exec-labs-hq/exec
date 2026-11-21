import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { BrowserChrome } from '../components/BrowserChrome.js';
import { profileController } from './profileFixtures.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('renders sleek browser toolbar with micro-action buttons and address bar', async () => {
  const onNavigate = vi.fn();
  const onBack = vi.fn();
  const onForward = vi.fn();
  const onReload = vi.fn();
  const onToggleInspector = vi.fn();
  const onOpenDevTools = vi.fn();
  const onOpenWindow = vi.fn();
  const onOpenSettings = vi.fn();
  const onSelectViewportPreset = vi.fn();

  await act(async () => {
    root.render(
      <BrowserChrome
        state={{
          url: 'https://example.com',
          title: 'Example',
          loading: false,
          canGoBack: true,
          canGoForward: false,
        }}
        onNavigate={onNavigate}
        onBack={onBack}
        onForward={onForward}
        onReload={onReload}
        inspectorActive={false}
        onToggleInspector={onToggleInspector}
        onOpenDevTools={onOpenDevTools}
        onOpenWindow={onOpenWindow}
        onOpenSettings={onOpenSettings}
        viewportPreset="responsive"
        onSelectViewportPreset={onSelectViewportPreset}
        profiles={profileController()}
      />,
    );
  });

  const addressInput = host.querySelector<HTMLInputElement>('input[aria-label="Address"]');
  expect(addressInput).not.toBeNull();
  expect(addressInput?.value).toBe('https://example.com');

  const devToolsButton = host.querySelector<HTMLButtonElement>('button[aria-label="Open Developer Tools"]');
  expect(devToolsButton).not.toBeNull();
  await act(async () => {
    devToolsButton?.click();
  });
  expect(onOpenDevTools).toHaveBeenCalledTimes(1);

  const moveWindowButton = host.querySelector<HTMLButtonElement>('button[aria-label="Move to separate window"]');
  expect(moveWindowButton).not.toBeNull();
  await act(async () => {
    moveWindowButton?.click();
  });
  expect(onOpenWindow).toHaveBeenCalledTimes(1);

  const inspectorButton = host.querySelector<HTMLButtonElement>('button[aria-label="Grab page element"]');
  expect(inspectorButton).not.toBeNull();
  await act(async () => {
    inspectorButton?.click();
  });
  expect(onToggleInspector).toHaveBeenCalledTimes(1);

  // backdrop-blur makes the bar its own stacking context; without a z-index the
  // page area painted after it sits above the options menu and eats its clicks.
  expect(host.firstElementChild?.classList.contains('z-10')).toBe(true);

  // Cookie import lives in Browser settings, not in the page chrome.
  expect(host.querySelector('button[aria-label="Import cookies and profiles"]')).toBeNull();
});

test('hides separate window button in standalone mode', async () => {
  await act(async () => {
    root.render(
      <BrowserChrome
        state={{
          url: 'https://example.com',
          title: 'Example',
          loading: false,
          canGoBack: false,
          canGoForward: false,
        }}
        onNavigate={vi.fn()}
        onBack={vi.fn()}
        onForward={vi.fn()}
        onReload={vi.fn()}
        inspectorActive={false}
        onToggleInspector={vi.fn()}
        onOpenDevTools={vi.fn()}
        onOpenWindow={vi.fn()}
        onOpenSettings={vi.fn()}
        viewportPreset="responsive"
        onSelectViewportPreset={vi.fn()}
        profiles={profileController()}
        isStandalone={true}
      />,
    );
  });

  const moveWindowButton = host.querySelector<HTMLButtonElement>('button[aria-label="Move to separate window"]');
  expect(moveWindowButton).toBeNull();
});

test('the click that focuses the address bar keeps the whole address selected', async () => {
  await act(async () => {
    root.render(
      <BrowserChrome
        state={{ url: 'https://doodles.google/', title: '', loading: false, canGoBack: false, canGoForward: false }}
        onNavigate={vi.fn()}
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
  const mouseUp = (): MouseEvent => {
    const event = new MouseEvent('mouseup', { bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    return event;
  };

  await act(async () => input.focus());
  // WebKit would collapse the focus-time selection on this mouseup, so a typed
  // URL got appended to the old one.
  expect(mouseUp().defaultPrevented).toBe(true);
  // Once focused, clicks place the caret normally.
  expect(mouseUp().defaultPrevented).toBe(false);
});

test('a word typed in the address bar is searched for, an address is opened as typed', async () => {
  const onNavigate = vi.fn();
  await act(async () => {
    root.render(
      <BrowserChrome
        state={{ url: '', title: '', loading: false, canGoBack: false, canGoForward: false }}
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
  const type = async (text: string): Promise<void> => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  };
  await type('hi');
  expect(onNavigate).toHaveBeenLastCalledWith('https://www.google.com/search?q=hi');
  await type('example.com');
  expect(onNavigate).toHaveBeenLastCalledWith('example.com');
});
