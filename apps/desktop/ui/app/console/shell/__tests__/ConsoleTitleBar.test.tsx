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
    workingAgents: 0,
    notificationsActive: false,
    onOpenNotifications: vi.fn(),
    themeMode: 'dark',
    onToggleTheme: vi.fn(),
    usageActive: false,
    onOpenUsage: vi.fn(),
    settingsActive: false,
    onToggleSettings: vi.fn(),
    onMouseDown: vi.fn(),
    onDoubleClick: vi.fn(),
    ...overrides,
  };
}

test('renders Back and Forward before the sidebar toggle button', async () => {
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

  const buttons = Array.from(host.querySelectorAll('header > div:first-child button'));
  expect(buttons).toHaveLength(3);

  expect(buttons[0]?.getAttribute('aria-label')).toBe('Back');
  expect(buttons[1]?.getAttribute('aria-label')).toBe('Forward');
  expect(buttons[2]?.getAttribute('aria-label')).toBe('Expand sidebar');

  await act(async () => (buttons[0] as HTMLButtonElement).click());
  expect(onBack).toHaveBeenCalledTimes(1);

  await act(async () => (buttons[1] as HTMLButtonElement).click());
  expect(onForward).toHaveBeenCalledTimes(1);

  await act(async () => (buttons[2] as HTMLButtonElement).click());
  expect(onToggleSidebar).toHaveBeenCalledTimes(1);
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

  const buttons = Array.from(host.querySelectorAll('header > div:first-child button'));
  expect(buttons[2]?.getAttribute('aria-label')).toBe('Collapse sidebar');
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

const voiceButton = (name: string): HTMLButtonElement | null => host.querySelector(`button[aria-label="${name}"]`);

test('an idle call offers Talk to Baymax and starts it on click', async () => {
  const onToggleVoice = vi.fn();
  await act(async () => { root.render(<ConsoleTitleBar {...defaultProps({ onToggleVoice, voiceLive: false })} />); });
  const button = voiceButton('Talk to Baymax');
  expect(button).not.toBeNull();
  expect(button?.getAttribute('aria-pressed')).toBe('false');
  await act(async () => button?.click());
  expect(onToggleVoice).toHaveBeenCalledTimes(1);
});

test('a live call offers End Baymax call instead', async () => {
  const onToggleVoice = vi.fn();
  await act(async () => { root.render(<ConsoleTitleBar {...defaultProps({ onToggleVoice, voiceLive: true })} />); });
  expect(voiceButton('Talk to Baymax')).toBeNull();
  const button = voiceButton('End Baymax call');
  expect(button?.getAttribute('aria-pressed')).toBe('true');
  await act(async () => button?.click());
  expect(onToggleVoice).toHaveBeenCalledTimes(1);
});

test('without a voice callback there is no Baymax action at all', async () => {
  await act(async () => { root.render(<ConsoleTitleBar {...defaultProps({ voiceLive: true })} />); });
  expect(voiceButton('Talk to Baymax')).toBeNull();
  expect(voiceButton('End Baymax call')).toBeNull();
});

test('does not render a working-agent count badge in the title bar when agents are working', async () => {
  await act(async () => { root.render(<ConsoleTitleBar {...defaultProps({ workingAgents: 3 })} />); });
  expect(host.querySelector('[aria-label*="agent working"]')).toBeNull();
  expect(host.querySelector('[aria-label*="agents working"]')).toBeNull();
});
