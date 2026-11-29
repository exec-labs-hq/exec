import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { ConsoleOverlayRegion } from '../../../../app/console/composition/ConsoleOverlayRegion.js';
import { setOnboardingActive } from '../../../onboarding/public.js';
import { DEFAULT_PANELS, type SidebarProps } from '../model.js';
import { SidebarHost } from '../SidebarHost.js';
import { SidebarSettingsBody } from '../SidebarSettingsBody.js';

const voicePillSpy = vi.hoisted(() => ({ overlayCovered: null as boolean | null }));

vi.mock('../../../notifications/public.js', () => ({ useNotificationOpener: () => vi.fn() }));
vi.mock('../../../settings/public.js', () => ({
  SettingsOverlay: () => null,
  settingsTabForRoute: () => 'usage',
  routeForSettingsTab: (tab: string) => `settings:${tab}`,
  SettingsNavigation: ({ activeTab, collapsed }: { activeTab: string; collapsed?: boolean }) => (
    <div data-testid="settings-nav" data-active={activeTab} data-collapsed={String(collapsed)} />
  ),
}));
vi.mock('../../../voice/public.js', () => ({
  VoiceErrorGate: () => null,
  readEffectiveAgent: () => ({ agent: null }),
  DictationSidebarDock: () => null,
  VoiceCallPillContainer: (props: { overlayCovered: boolean }) => {
    voicePillSpy.overlayCovered = props.overlayCovered;
    return null;
  },
}));
vi.mock('../../command-palette/ExecCommandPalette.js', () => ({ ExecCommandPalette: () => null }));
vi.mock('../SidebarAccountButton.js', () => ({ SidebarAccountButton: () => <div data-testid="account" /> }));
vi.mock('../SidebarCollapsedAccount.js', () => ({
  SidebarCollapsedAccount: () => <button type="button" aria-label="Account and settings" data-testid="account-menu-trigger" />,
}));
vi.mock('../useThreadSessions.js', () => ({ useThreadSessions: () => ({ activeParallelCount: 0 }) }));
vi.mock('../../../orchestration/public.js', () => ({ useOptionalOrchestration: () => null }));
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
  }),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  voicePillSpy.overlayCovered = null;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setOnboardingActive(false);
});

const settings = { activeTab: 'usage' as const, onTabChange: vi.fn() };

function makeHostProps(collapsed: boolean): SidebarProps {
  return {
    workspace: { version: 1, repositories: [], threads: [] },
    activeThreadId: null,
    selectedRepositoryId: null,
    activeTaskConversationId: null,
    activePage: 'settings:usage',
    settings,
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

test('SidebarHost retains #sidebar-voice-dock and account controls across expanded and collapsed Settings', async () => {
  await act(async () => root.render(<SidebarHost {...makeHostProps(false)} />));
  const nav = host.querySelector('[data-testid="settings-nav"]')!;
  expect(nav.getAttribute('data-active')).toBe('usage');
  expect(nav.getAttribute('data-collapsed')).toBe('false');
  expect(host.querySelector('#sidebar-voice-dock[data-sidebar-voice-dock="expanded"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="account"]')).not.toBeNull();

  await act(async () => root.render(<SidebarHost {...makeHostProps(true)} />));
  expect(host.querySelector('[data-testid="settings-nav"]')?.getAttribute('data-collapsed')).toBe('true');
  expect(host.querySelector('#sidebar-voice-dock[data-sidebar-voice-dock="collapsed"]')).not.toBeNull();
  expect(host.querySelector('button[aria-label="Account and settings"]')).not.toBeNull();
});

test('settings has no Back to app row, expanded or collapsed', async () => {
  for (const collapsed of [false, true]) {
    await act(async () => root.render(<SidebarSettingsBody settings={settings} collapsed={collapsed} />));
    expect(host.querySelector('button[aria-label="Back to app"]')).toBeNull();
    expect(host.textContent).not.toContain('Back to app');
  }
});

const OVERLAY_PORTS = {
  root: {
    route: 'settings:usage',
    routeState: { isSettingsRoute: true },
    currentUser: null,
    taskRuntimeState: { taskState: { tasks: [], nextCursor: null } },
    health: { core: { state: 'ready', message: '' } },
    voiceInputEnabled: true,
    voice: {
      status: { sessionState: 'listening', muted: false, error: null, unavailable: false, liveSessionId: 'call-1' },
      actions: { dismissError: vi.fn(), start: vi.fn(), end: vi.fn(), retry: vi.fn(), retryCall: vi.fn(), setMuted: vi.fn() },
    },
    coreUnavailable: false,
    coreRecovering: false,
    coreIncompatible: false,
  },
  shell: { navigate: vi.fn(), navigateExplicitly: vi.fn(), closeSettings: vi.fn(), confirmQuit: vi.fn() },
  lifecycle: { openTaskConversation: vi.fn() },
  composer: {
    lesson: { progress: null, stop: vi.fn() },
    voiceDestination: {
      destination: { kind: 'tasks' }, sessionAgent: null, projects: [], open: null, openChatAgent: null,
      agentPick: null, tasksAgent: { openTask: null, home: { harnessId: 'pi', modelId: null } },
      chooseDestination: vi.fn(), pickAgent: vi.fn(), loadModels: vi.fn(), openRequest: vi.fn(),
    },
  },
} as never;

test('ConsoleOverlayRegion keeps VoiceCallPillContainer docked (overlayCovered === false) during healthy Settings routes', () => {
  renderToStaticMarkup(<ConsoleOverlayRegion ports={OVERLAY_PORTS} />);
  expect(voicePillSpy.overlayCovered).toBe(false);
});

test('ConsoleOverlayRegion marks VoiceCallPillContainer overlayCovered while onboarding is active', async () => {
  setOnboardingActive(true);
  await act(async () => root.render(<ConsoleOverlayRegion ports={OVERLAY_PORTS} />));
  expect(voicePillSpy.overlayCovered).toBe(true);
});
