import type { FileNode } from '../../../../entities/workspace/model/files.js';

export interface WorkspaceFileTreeNode extends FileNode {
  expanded?: boolean;
  loading?: boolean;
  children?: WorkspaceFileTreeNode[];
}

export function updateWorkspaceFileTreeNode(
  nodes: WorkspaceFileTreeNode[],
  path: string,
  update: (node: WorkspaceFileTreeNode) => WorkspaceFileTreeNode,
): WorkspaceFileTreeNode[] {
  return nodes.map((node) =>
    node.path === path
      ? update(node)
      : node.children
        ? { ...node, children: updateWorkspaceFileTreeNode(node.children, path, update) }
        : node,
  );
}
