import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LibraryCollapsibleProjectGroup } from '../components/LibraryCollapsibleProjectGroup.js';
import type { LibraryProjectGroup } from '../model/filter-items.js';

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
  const group: LibraryProjectGroup = {
    repositoryId: 'r1',
    repositoryName: 'Vox',
    branchName: 'main',
    updatedAt: 100,
    fileCount: 1,
    generationCount: 0,
    artifactCount: 0,
    canvasCount: 0,
    items: [],
  };

  await act(async () => {
    root.render(
      <LibraryCollapsibleProjectGroup
        group={group}
        openingId={null}
        onOpen={vi.fn()}
      >
        <div>custom children</div>
      </LibraryCollapsibleProjectGroup>,
    );
  });

  const toggleBtn = host.querySelector('button[aria-label="Toggle Vox"]');
  expect(toggleBtn).not.toBeNull();
  expect(toggleBtn?.classList.contains('group')).toBe(true);

  const toggleIcon = host.querySelector('[data-toggle-icon]');
  expect(toggleIcon).not.toBeNull();
  expect(toggleIcon?.classList.contains('bg-muted/60')).toBe(true);
  expect(toggleIcon?.classList.contains('rounded-sm')).toBe(true);
  expect(toggleIcon?.classList.contains('border')).toBe(true);
  expect(toggleIcon?.classList.contains('hover:bg-accent')).toBe(true);
  expect(toggleIcon?.classList.contains('interactive-surface')).toBe(true);

  expect(host.textContent).toContain('custom children');
  expect(toggleBtn?.classList.contains('justify-between')).toBe(true);
  const countBadge = toggleBtn?.querySelector('span.rounded-pill');
  expect(countBadge).not.toBeNull();
  expect(countBadge?.parentElement).toBe(toggleBtn);
  expect(countBadge?.textContent).toBe('0');

  await act(async () => (toggleBtn as HTMLButtonElement).click());
  expect(host.textContent).not.toContain('custom children');
  await act(async () => (toggleBtn as HTMLButtonElement).click());
  expect(host.textContent).toContain('custom children');
});
