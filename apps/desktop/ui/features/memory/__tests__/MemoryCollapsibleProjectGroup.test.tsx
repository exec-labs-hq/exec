import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { MemoryCollapsibleProjectGroup } from '../components/MemoryCollapsibleProjectGroup.js';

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

test('renders toggle button with default background, border radius, and lighter hover style', async () => {
  await act(async () => {
    root.render(
      <MemoryCollapsibleProjectGroup name="Exec" count={3}>
        <div>child item</div>
      </MemoryCollapsibleProjectGroup>,
    );
  });

  const toggleBtn = host.querySelector('button[aria-label="Toggle Exec"]');
  expect(toggleBtn).not.toBeNull();
  expect(toggleBtn?.classList.contains('group')).toBe(true);

  const toggleIcon = host.querySelector('[data-toggle-icon]');
  expect(toggleIcon).not.toBeNull();
  expect(toggleIcon?.classList.contains('bg-muted/60')).toBe(true);
  expect(toggleIcon?.classList.contains('rounded-sm')).toBe(true);
  expect(toggleIcon?.classList.contains('border')).toBe(true);
  expect(toggleIcon?.classList.contains('hover:bg-accent')).toBe(true);
  expect(toggleIcon?.classList.contains('interactive-surface')).toBe(true);

  // Toggling collapses and expands content
  expect(host.textContent).toContain('child item');
  await act(async () => (toggleBtn as HTMLButtonElement).click());
  expect(host.textContent).not.toContain('child item');
  await act(async () => (toggleBtn as HTMLButtonElement).click());
  expect(host.textContent).toContain('child item');
});
