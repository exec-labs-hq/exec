import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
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
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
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
