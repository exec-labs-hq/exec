import { expect, test } from 'vitest';

import { updateWorkspaceFileTreeNode, type WorkspaceFileTreeNode } from '../model/file-tree.js';

test('file tree updates a nested folder without mutating untouched branches', () => {
  const tree: WorkspaceFileTreeNode[] = [
    {
      kind: 'folder', name: 'src', path: '/workspace/src', children: [
        { kind: 'folder', name: 'feature', path: '/workspace/src/feature' },
      ],
    },
    { kind: 'file', name: 'README.md', path: '/workspace/README.md' },
  ];

  const updated = updateWorkspaceFileTreeNode(tree, '/workspace/src/feature', (node) => ({
    ...node, expanded: true,
  }));

  expect(updated).not.toBe(tree);
  expect(updated[0]).not.toBe(tree[0]);
  expect(updated[1]).toBe(tree[1]);
  expect(updated[0]?.children?.[0]).toMatchObject({ expanded: true });
});
