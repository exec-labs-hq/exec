import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setOnboardingActive } from '../../../onboarding/public.js';
import { useSidebarController, type SidebarController } from '../useSidebarController.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

vi.mock('@clerk/react', () => ({
  useUser: () => ({ user: { id: 'user-1' } }),
}));
vi.mock('../../../notifications/public.js', () => ({
  openCount: () => 0,
  useNotifications: () => ({ summary: null }),
}));
vi.mock('../../../memory/public.js', () => ({
  useMemoryOverview: () => ({ overview: null }),
}));

let host: HTMLDivElement;
let root: Root;
let state: SidebarController;

function Probe({
  activeTaskConversationId = null,
  activeThreadId = null,
  selectedRepositoryId = null,
  revealTasksRequest = 0,
}: {
  activeTaskConversationId?: string | null;
  activeThreadId?: string | null;
  selectedRepositoryId?: string | null;
  revealTasksRequest?: number;
}): null {
  state = useSidebarController({
    activeTaskConversationId,
    activeThreadId,
    selectedRepositoryId,
    revealTasksRequest,
    onNavigate: vi.fn(),
    onStartRepositoryWork: vi.fn(),
  });
  return null;
}

beforeEach(() => {
  localStorage.clear();
  setOnboardingActive(false);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  setOnboardingActive(false);
  await act(async () => root.unmount());
  host.remove();
});

test('opening a Bot or returning from a Bot Editor expands the Bots section even after repository work', async () => {
  await act(async () => root.render(<Probe selectedRepositoryId="repo-1" />));
  expect(state.panels).toEqual({ repositoriesCollapsed: false, tasksCollapsed: true });

  await act(async () => root.render(<Probe selectedRepositoryId="repo-1" activeTaskConversationId="bot-a" />));
  expect(state.panels).toEqual({ repositoriesCollapsed: true, tasksCollapsed: false });

  await act(async () => {
    state.setPanels({ repositoriesCollapsed: true, tasksCollapsed: true });
  });
  expect(state.panels.tasksCollapsed).toBe(true);

  await act(async () => root.render(
    <Probe selectedRepositoryId="repo-1" activeTaskConversationId="bot-a" revealTasksRequest={1} />,
  ));
  expect(state.panels).toEqual({ repositoriesCollapsed: true, tasksCollapsed: false });
});

test('Cmd+K toggles palette normally, but is ignored while onboarding or a modal dialog is open', async () => {
  const pressCmdK = async (): Promise<void> => {
    await act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }),
      );
    });
  };

  await act(async () => root.render(<Probe />));
  expect(state.paletteOpen).toBe(false);

  await act(async () => {
    setOnboardingActive(true);
  });
  await pressCmdK();
  expect(state.paletteOpen).toBe(false);

  await act(async () => {
    setOnboardingActive(false);
  });

  const dialog = document.createElement('dialog');
  dialog.setAttribute('open', '');
  document.body.append(dialog);
  try {
    await pressCmdK();
    expect(state.paletteOpen).toBe(false);
  } finally {
    dialog.remove();
  }

  await pressCmdK();
  expect(state.paletteOpen).toBe(true);
});
