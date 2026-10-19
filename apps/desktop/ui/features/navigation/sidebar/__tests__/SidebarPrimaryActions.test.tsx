import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { SidebarPrimaryActions } from '../SidebarPrimaryActions.js';

function render(collapsed: boolean, onNavigate = vi.fn()): { container: HTMLElement; onNavigate: typeof onNavigate } {
  const container = document.createElement('div');
  document.body.append(container);
  act(() => {
    createRoot(container).render(
      <SidebarPrimaryActions
        activePage=""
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
});

test('collapsed rail is icon-only with accessible names and navigation', () => {
  const { container, onNavigate } = render(true);
  for (const label of ['Home', 'Search', 'Library', 'Memory', 'Plans', 'Loops']) {
    expect(container.querySelector(`button[aria-label="${label}"]`)).not.toBeNull();
  }
  const loops = container.querySelector<HTMLButtonElement>('button[aria-label="Loops"]');
  expect(loops).not.toBeNull();
  act(() => loops?.click());
  expect(onNavigate).toHaveBeenCalledWith('loops');
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Library"]')?.click());
  expect(onNavigate).toHaveBeenLastCalledWith('library');
});
