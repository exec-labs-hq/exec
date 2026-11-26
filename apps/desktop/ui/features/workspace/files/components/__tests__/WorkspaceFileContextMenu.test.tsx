import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { WorkspaceFileContextMenu, type WorkspaceFileMenuTarget } from '../WorkspaceFileContextMenu.js';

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

async function open(target: WorkspaceFileMenuTarget): Promise<void> {
  await act(async () => {
    root.render(<WorkspaceFileContextMenu target={target} trigger={() => host} onAction={vi.fn()} onDismiss={vi.fn()} />);
  });
}
const rows = () => [...document.querySelectorAll('[role="menuitem"]')].map((row) => row.textContent);

test('a saved resource folder shows its title and offers neither Rename nor Delete', async () => {
  await open({ kind: 'folder', name: 'first-cut', path: '/repo/editor/first-cut', title: 'Final cut', managed: true, x: 0, y: 0 });
  expect(document.querySelector('[aria-label="Actions for Final cut"]')).not.toBeNull();
  expect(rows()).toContain('Reveal in Finder');
  expect(rows()).not.toContain('Rename');
  expect(rows()).not.toContain('Delete');
});

test('an ordinary folder still offers Rename and Delete', async () => {
  await open({ kind: 'folder', name: 'plain', path: '/repo/notes/plain', x: 0, y: 0 });
  expect(document.querySelector('[aria-label="Actions for plain"]')).not.toBeNull();
  expect(rows()).toEqual(expect.arrayContaining(['Rename', 'Delete']));
});
