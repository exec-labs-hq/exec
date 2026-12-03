import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { SidebarPrimaryActions } from '../SidebarPrimaryActions.js';

let root: Root;
let container: HTMLElement;

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(collapsed: boolean, activePage = '') {
  const onNavigate = vi.fn();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <SidebarPrimaryActions
        activePage={activePage}
        attentionCount={2}
        collapsed={collapsed}
        onNavigate={onNavigate}
        onOpenSearch={vi.fn()}
        searchOpen={false}
      />,
    );
  });
  return { container, onNavigate };
}

test('expanded rail shows visible labels', () => {
  const { container } = render(false);
  expect(container.textContent).toContain('Loops');
  expect(container.textContent).toContain('Voice history');
  expect(container.textContent).not.toContain('Inbox');
});

test('collapsed rail is icon-only with accessible names and navigation', () => {
  const { container, onNavigate } = render(true);
  for (const label of ['Home', 'Search', 'Voice history', 'Library', 'Memory', 'Plans', 'Loops']) {
    expect(container.querySelector(`button[aria-label="${label}"]`)).not.toBeNull();
  }
  const loops = container.querySelector<HTMLButtonElement>('button[aria-label="Loops"]');
  expect(loops).not.toBeNull();
  act(() => loops?.click());
  expect(onNavigate).toHaveBeenCalledWith('loops');
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Library"]')?.click());
  expect(onNavigate).toHaveBeenLastCalledWith('library');
});

test('collapsed Voice history is named, active on its own page, and opens the history route', () => {
  const { container, onNavigate } = render(true, 'voice-history');
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="Voice history"]');
  expect(button?.getAttribute('aria-current')).toBe('page');
  act(() => button?.click());
  expect(onNavigate).toHaveBeenCalledWith('voice-history');
});
