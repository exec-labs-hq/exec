import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConsoleFeatureRoutes } from '../../../../app/console/composition/ConsoleFeatureRoutes.js';
import { ConsoleOverlayRegion } from '../../../../app/console/composition/ConsoleOverlayRegion.js';
import { selectConsoleRoute } from '../../../../app/console/model/route.js';
import { SettingsOverlay } from '../SettingsOverlay.js';

vi.mock('../../../notifications/public.js', () => ({
  useNotificationOpener: () => vi.fn(),
  NotificationsRouteScreen: ({ active, renderPage }: { active: boolean; renderPage: () => React.JSX.Element }) =>
    active ? renderPage() : null,
  NotificationsPage: () => <div data-testid="notifications-page" />,
}));
vi.mock('../../../plans/public.js', () => ({
  PlansPage: () => null,
  PlansRouteScreen: () => null,
  parsePlanRouteTarget: () => null,
}));
vi.mock('../../../loops/public.js', () => ({ LoopsRouteScreen: () => null }));
vi.mock('../../../memory/public.js', () => ({ MemoryPage: () => null, MemoryRouteScreen: () => null }));
vi.mock('../../../library/public.js', () => ({ LibraryPage: () => null }));
vi.mock('../../../voice/public.js', () => ({
  VoiceErrorGate: () => null,
  VoiceCallPillContainer: () => null,
  DictationSidebarDock: () => null,
  readEffectiveAgent: () => ({ agent: null }),
}));
vi.mock('../SettingsSectionContent.js', () => ({
  SettingsSectionContent: ({ activeTab }: { activeTab: string }) =>
    activeTab === 'notifications' ? <div data-testid="notifications-page" /> : null,
}));

let host: HTMLDivElement;
let root: Root;
let modal: HTMLElement;
const close = vi.fn();

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  close.mockClear();
  await act(async () => root.render(<SettingsOverlay activeTab="general" onClose={close} />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  modal?.remove();
  vi.restoreAllMocks();
});

const escape = async () => act(async () => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
});

test('closed native dialogs retained in the DOM do not prevent Settings Escape', async () => {
  modal = document.createElement('dialog');
  modal.setAttribute('role', 'alertdialog');
  document.body.append(modal);
  await escape();
  expect(close).toHaveBeenCalledOnce();
});

test('an open native dialog owns Escape before Settings', async () => {
  modal = document.createElement('dialog');
  modal.setAttribute('open', '');
  document.body.append(modal);
  await escape();
  expect(close).not.toHaveBeenCalled();
});

test.each(['visible', 'hidden', 'display-none'] as const)('only a visible custom modal owns Escape (%s)', async (visibility) => {
  modal = document.createElement('div');
  modal.setAttribute('role', 'dialog');
  vi.spyOn(modal, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 100, 100)] as unknown as DOMRectList);
  if (visibility === 'hidden') modal.style.visibility = 'hidden';
  if (visibility === 'display-none') modal.style.display = 'none';
  document.body.append(modal);
  await escape();
  expect(close).toHaveBeenCalledTimes(visibility === 'visible' ? 0 : 1);
});

test('outer SettingsOverlay container uses bg-background without bracketed [padding-block:inherit]', () => {
  const region = host.querySelector<HTMLElement>('[role="region"][aria-label="Settings"]')!;
  expect(region.className).toContain('bg-background');
  expect(region.className).not.toContain('[padding-block:inherit]');
});

test.each(['input', 'textarea', 'select'] as const)('ignores Escape while focus is inside <%s>', async (tag) => {
  const field = document.createElement(tag);
  host.append(field);
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  expect(close).not.toHaveBeenCalled();
});

test('ignores Escape while focus is inside contenteditable or when a menu or listbox is open', async () => {
  const editable = document.createElement('div');
  editable.setAttribute('contenteditable', 'true');
  host.append(editable);
  await act(async () => {
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  expect(close).not.toHaveBeenCalled();

  for (const role of ['menu', 'listbox'] as const) {
    const overlay = document.createElement('div');
    overlay.setAttribute('role', role);
    document.body.append(overlay);
    await escape();
    overlay.remove();
    expect(close).not.toHaveBeenCalled();
  }
});

test('standalone notifications route mounts NotificationsPage only once without mounting SettingsOverlay', async () => {
  const route = 'notifications';
  const routeState = selectConsoleRoute(route, {});
  const ports = {
    conversation: { route: null },
    plans: { openPlanInWorkspace: vi.fn() },
    root: {
      route,
      routeState,
      homeDraft: {},
      currentUser: { id: 'u1' },
      workspace: { repositories: [], threads: [] },
      taskRuntimeState: { taskState: { tasks: [], nextCursor: null } },
      health: { core: { state: 'ready', message: '' } },
      voiceInputEnabled: false,
      voice: {
        status: { sessionState: 'idle', muted: false, error: null, unavailable: false, liveSessionId: null },
        actions: { dismissError: vi.fn(), start: vi.fn(), end: vi.fn(), retry: vi.fn(), retryCall: vi.fn(), setMuted: vi.fn() },
      },
      coreUnavailable: false,
      coreRecovering: false,
      coreIncompatible: false,
    },
    shell: { navigate: vi.fn(), navigateExplicitly: vi.fn(), closeSettings: vi.fn(), confirmLeave: vi.fn(), navigateAfterLeaveConfirmed: vi.fn(), confirmQuit: vi.fn(), runExplicitThreadAction: vi.fn() },
    workspace: { activeThreadId: null, workspaceTabs: [], workspaceTabsByThreadRef: { current: new Map() }, activeRepository: null },
    library: { open: vi.fn(), openBrowserUrl: vi.fn(), openingId: null, error: null },
    workspaceCommands: { openThreadConversation: vi.fn() },
    lifecycle: { openTaskConversation: vi.fn() },
    composer: {
      lesson: { progress: null, stop: vi.fn() },
      voiceDestination: {
        destination: { kind: 'tasks' }, sessionAgent: null, projects: [], open: null, openChatAgent: null,
        agentPick: null, tasksAgent: { openTask: null, home: { harnessId: 'pi', modelId: null } },
        chooseDestination: vi.fn(), pickAgent: vi.fn(), loadModels: vi.fn(), openRequest: vi.fn(),
      },
    },
  };

  await act(async () => {
    root.render(
      <>
        <ConsoleFeatureRoutes ports={ports as never} />
        <ConsoleOverlayRegion ports={ports as never} />
      </>,
    );
  });
  expect(host.querySelectorAll('[data-testid="notifications-page"]')).toHaveLength(1);
  expect(host.querySelector('[role="region"][aria-label="Settings"]')).toBeNull();
});
