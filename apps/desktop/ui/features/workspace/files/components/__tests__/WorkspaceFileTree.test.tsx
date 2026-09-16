import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { WorkspaceFileTreeNode } from '../../model/file-tree.js';
import { WorkspaceFileTree } from '../WorkspaceFileTree.js';

let host: HTMLDivElement;
let root: Root;

const tree: WorkspaceFileTreeNode[] = [
  {
    kind: 'folder', name: 'src', path: '/repo/src', expanded: true, children: [
      { kind: 'file', name: 'app.ts', path: '/repo/src/app.ts', badge: 'ts' },
    ],
  },
  { kind: 'file', name: 'README.md', path: '/repo/README.md' },
];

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

test('keeps lazy nested rows, depth, selected-file, and menu callbacks', async () => {
  const onToggleFolder = vi.fn();
  const onOpenFile = vi.fn();
  const onFileContextMenu = vi.fn();
  const onFileKeyDown = vi.fn();
  const onRootContextMenu = vi.fn();
  await act(async () => {
    root.render(
      <WorkspaceFileTree
        rootPath="/repo"
        rootLabel="repo"
        tree={tree}
        loading={false}
        error={null}
        collapsed={false}
        activeFilePath="/repo/src/app.ts"
        hasRootMenu
        onToggleRoot={vi.fn()}
        onRootContextMenu={onRootContextMenu}
        onRootKeyDown={vi.fn()}
        onToggleFolder={onToggleFolder}
        onOpenFile={onOpenFile}
        onFileContextMenu={onFileContextMenu}
        onFileKeyDown={onFileKeyDown}
        renderFolderIcon={(name) => <span data-folder-icon={name} />}
        renderFileIcon={(name) => <span data-file-icon={name} />}
      />,
    );
  });

  const folder = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('src'));
  const file = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('app.ts'));
  const rootButton = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('repo'));
  expect(folder?.getAttribute('aria-expanded')).toBe('true');
  expect(file?.className).toContain('bg-accent');
  expect(file?.style.paddingLeft).toBe('37px');
  await act(async () => folder?.click());
  expect(onToggleFolder).toHaveBeenCalledWith(tree[0]);
  await act(async () => file?.click());
  expect(onOpenFile).toHaveBeenCalledWith(tree[0]?.children?.[0]);
  await act(async () => file?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })));
  expect(onFileContextMenu).toHaveBeenCalledWith(expect.anything(), tree[0]?.children?.[0]);
  await act(async () => file?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ContextMenu' })));
  expect(onFileKeyDown).toHaveBeenCalledWith(expect.anything(), tree[0]?.children?.[0]);
  await act(async () => rootButton?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })));
  expect(onRootContextMenu).toHaveBeenCalledOnce();
});
