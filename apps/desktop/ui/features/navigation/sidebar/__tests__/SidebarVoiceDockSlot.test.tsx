// @vitest-environment happy-dom
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SidebarHost } from '../SidebarHost.js';
import { DEFAULT_PANELS, type SidebarProps } from '../model.js';

vi.mock('../../command-palette/ExecCommandPalette.js', () => ({
  ExecCommandPalette: () => null,
}));
vi.mock('../SidebarPrimaryActions.js', () => ({
  SidebarPrimaryActions: () => <div data-testid="primary-actions" />,
}));
vi.mock('../SidebarRepositoryPanel.js', () => ({
  SidebarRepositoryPanel: () => <div data-testid="repository-panel" />,
}));
vi.mock('../SidebarTasksPanel.js', () => ({
  SidebarTasksPanel: () => <div data-testid="tasks-panel" />,
}));
vi.mock('@clerk/react', () => ({ useUser: () => ({ user: null }) }));
vi.mock('../SidebarAccountButton.js', () => ({
  SidebarAccountButton: () => <button type="button" data-testid="account-control">Account</button>,
}));
vi.mock('../useThreadSessions.js', () => ({
  useThreadSessions: () => ({ activeParallelCount: 0 }),
}));
vi.mock('../../../orchestration/public.js', () => ({
  useOptionalOrchestration: () => null,
}));
vi.mock('../useSidebarController.js', () => ({
  useSidebarController: () => ({
    attentionCount: 0,
    memoryAttentionCount: 0,
    openRepositoryTarget: vi.fn(),
    paletteOpen: false,
    panels: DEFAULT_PANELS,
    repositoryMenuAnchor: createRef<HTMLButtonElement>(),
    repositoryMenuOpen: false,
    setPaletteOpen: vi.fn(),
    setPanels: vi.fn(),
    setRepositoryMenuOpen: vi.fn(),
    startRepositoryWork: vi.fn(),
    startWidthDrag: vi.fn(),
  }),
}));
vi.mock('@astryxdesign/core/Icon', () => ({ Icon: () => <span /> }));
vi.mock('@astryxdesign/core/Tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));

function makeProps(collapsed: boolean): SidebarProps {
  return {
    workspace: { version: 1, repositories: [], threads: [] },
    activeThreadId: null,
    selectedRepositoryId: null,
    activeTaskConversationId: null,
    activePage: 'home',
    collapsed,
    onExpand: collapsed ? vi.fn() : undefined,
    width: 240,
    onResizeWidth: vi.fn(),
    onNavigate: vi.fn(),
    onRepositoryAction: vi.fn(),
    onStartRepositoryWork: vi.fn(),
    onRemoveThread: vi.fn(),
    onDeleteRepository: vi.fn(),
    taskState: { tasks: [], nextCursor: null },
    onOpenTask: vi.fn(),
  };
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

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

test('expanded SidebarHost renders #sidebar-voice-dock in the footer above the account control', async () => {
  await act(async () => root.render(<SidebarHost {...makeProps(false)} />));

  const dock = host.querySelector<HTMLElement>('#sidebar-voice-dock');
  const account = host.querySelector<HTMLElement>('[data-testid="account-control"]');
  expect(dock).not.toBeNull();
  expect(account).not.toBeNull();
  expect(dock?.getAttribute('data-sidebar-voice-dock')).toBe('expanded');
  expect(dock?.parentElement).toBe(account?.parentElement);
  expect(Boolean(dock!.compareDocumentPosition(account!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
});

test('collapsed SidebarHost pins #sidebar-voice-dock to the rail bottom above the account entry', async () => {
  await act(async () => root.render(<SidebarHost {...makeProps(true)} />));

  const dock = host.querySelector<HTMLElement>('#sidebar-voice-dock');
  expect(dock).not.toBeNull();
  expect(dock?.getAttribute('data-sidebar-voice-dock')).toBe('collapsed');
  expect(dock?.parentElement?.className).toContain('mt-auto');
  expect(host.querySelector('button[aria-label="Settings"]')).toBeNull();
  const account = host.querySelector<HTMLElement>('button[aria-label="Account and settings"]');
  expect(account).not.toBeNull();
  expect(Boolean(dock!.compareDocumentPosition(account!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
});
