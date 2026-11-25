import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { WorkspaceRailDestinations } from '../WorkspaceRailDestinations.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('renders the trailing action after the destinations, pinned to the end', async () => {
  const onSelect = vi.fn();
  await act(async () => root.render(
    <WorkspaceRailDestinations activeTab="all" onSelect={onSelect} trailing={<button type="button" aria-label="Pinned" />} />,
  ));
  const labels = [...host.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'));
  expect(labels).toEqual(['All files', 'Changes', 'Agent sessions', 'Pinned']);
  expect(host.querySelector('button[aria-label="Pinned"]')?.parentElement?.className).toContain('ml-auto');
});

test('renders no trailing slot when none is given', async () => {
  await act(async () => root.render(<WorkspaceRailDestinations activeTab="all" onSelect={vi.fn()} />));
  expect(host.querySelector('.ml-auto')).toBeNull();
});
