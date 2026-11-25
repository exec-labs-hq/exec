import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTitleBar, type ConsoleTitleBarProps } from '../ConsoleTitleBar.js';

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

function defaultProps(overrides?: Partial<ConsoleTitleBarProps>): ConsoleTitleBarProps {
  return {
    isFullscreen: false,
    sidebarOpen: true,
    onToggleSidebar: vi.fn(),
    canBack: true,
    canForward: true,
    onBack: vi.fn(),
    onForward: vi.fn(),
    title: null,
    showFilesPanelToggle: false,
    filesPanelOpen: false,
    onToggleFilesPanel: vi.fn(),
    onMouseDown: vi.fn(),
    onDoubleClick: vi.fn(),
    ...overrides,
  };
}

test('renders the sidebar toggle before Back and Forward when collapsed so DOM/Tab order matches visual order', async () => {
  const onBack = vi.fn();
  const onForward = vi.fn();
  const onToggleSidebar = vi.fn();

  await act(async () => {
    root.render(
      <ConsoleTitleBar
        {...defaultProps({
          sidebarOpen: false,
          onBack,
          onForward,
          onToggleSidebar,
        })}
      />,
    );
  });

  const buttons = Array.from(host.querySelectorAll('header button'));
  expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Expand sidebar', 'Back', 'Forward']);
  expect(buttons[0]?.closest('.win-nav-sidebar-toggle')).not.toBeNull();

  await act(async () => (buttons[0] as HTMLButtonElement).click());
  expect(onToggleSidebar).toHaveBeenCalledTimes(1);

  await act(async () => (buttons[1] as HTMLButtonElement).click());
  expect(onBack).toHaveBeenCalledTimes(1);

  await act(async () => (buttons[2] as HTMLButtonElement).click());
  expect(onForward).toHaveBeenCalledTimes(1);
});

test('sidebar toggle label changes to Collapse sidebar when sidebarOpen is true', async () => {
  await act(async () => {
    root.render(
      <ConsoleTitleBar
        {...defaultProps({
          sidebarOpen: true,
        })}
      />,
    );
  });

  expect(host.querySelector('.win-nav-sidebar-toggle button')?.getAttribute('aria-label')).toBe('Collapse sidebar');
});

test('disables back and forward when canBack and canForward are false', async () => {
  await act(async () => {
    root.render(
      <ConsoleTitleBar
        {...defaultProps({
          canBack: false,
          canForward: false,
        })}
      />,
    );
  });

  const backBtn = host.querySelector('button[aria-label="Back"]') as HTMLButtonElement;
  const fwdBtn = host.querySelector('button[aria-label="Forward"]') as HTMLButtonElement;

  expect(backBtn.disabled).toBe(true);
  expect(fwdBtn.disabled).toBe(true);
});

test('keeps only navigation and the files panel toggle in the title bar, with explicit button types', async () => {
  await act(async () => { root.render(<ConsoleTitleBar {...defaultProps({ showFilesPanelToggle: true })} />); });
  const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('header button'));
  expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Back', 'Forward', 'Collapse sidebar', 'Toggle files panel']);
  expect(buttons.map((button) => button.getAttribute('type'))).toEqual(['button', 'button', 'button', 'button']);
});
