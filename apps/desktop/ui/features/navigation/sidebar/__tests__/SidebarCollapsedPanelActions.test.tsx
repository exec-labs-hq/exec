import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { SidebarCollapsedPanelActions } from '../SidebarCollapsedPanelActions.js';

function click(label: string, onExpand: () => void, setPanels: (panels: unknown) => void): void {
  const container = document.createElement('div');
  document.body.append(container);
  act(() => {
    createRoot(container).render(<SidebarCollapsedPanelActions active={null} showEarlierTasks onExpand={onExpand} setPanels={setPanels} />);
  });
  act(() => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.click());
}

test('Projects expands the sidebar with the projects panel open', () => {
  const onExpand = vi.fn();
  const setPanels = vi.fn();
  click('Projects', onExpand, setPanels);
  expect(setPanels).toHaveBeenCalledWith({ repositoriesCollapsed: false, tasksCollapsed: true });
  expect(onExpand).toHaveBeenCalledTimes(1);
});

test('Earlier tasks expands the sidebar with the tasks panel open', () => {
  const onExpand = vi.fn();
  const setPanels = vi.fn();
  click('Earlier tasks', onExpand, setPanels);
  expect(setPanels).toHaveBeenCalledWith({ repositoriesCollapsed: true, tasksCollapsed: false });
  expect(onExpand).toHaveBeenCalledTimes(1);
});

test('only the active panel entry is highlighted', () => {
  const container = document.createElement('div');
  document.body.append(container);
  act(() => {
    createRoot(container).render(<SidebarCollapsedPanelActions active="tasks" showEarlierTasks onExpand={vi.fn()} setPanels={vi.fn()} />);
  });
  expect(container.querySelector('button[aria-label="Earlier tasks"]')?.className).toContain('bg-accent');
  expect(container.querySelector('button[aria-label="Projects"]')?.className).not.toContain('bg-accent');
});

test('Earlier tasks is hidden when no legacy rows exist', () => {
  const container = document.createElement('div');
  document.body.append(container);
  act(() => {
    createRoot(container).render(<SidebarCollapsedPanelActions active={null} onExpand={vi.fn()} setPanels={vi.fn()} />);
  });
  expect(container.querySelector('button[aria-label="Earlier tasks"]')).toBeNull();
  expect(container.querySelector('button[aria-label="Projects"]')).not.toBeNull();
});
