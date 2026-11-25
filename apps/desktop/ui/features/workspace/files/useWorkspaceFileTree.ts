import { useCallback, useEffect, useRef, useState } from 'react';

import { showErrorToast } from '../../../components/toast.js';
import { readDirectory } from '../../../platform/tauri/files/entries.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import {
  updateWorkspaceFileTreeNode,
  type WorkspaceFileTreeNode,
} from './model/file-tree.js';

interface UseWorkspaceFileTreeOptions<IconManifest> {
  filesVersion: number;
  loadIconManifest: () => Promise<IconManifest>;
  rootPath: string | null;
}

export interface WorkspaceFileTree<IconManifest> {
  icons: IconManifest | null;
  toggleFolder: (folder: WorkspaceFileTreeNode) => Promise<void>;
  tree: WorkspaceFileTreeNode[];
  treeError: string | null;
  treeLoading: boolean;
}

/** Owns lazy root and folder reads for the active workspace file tree. */
export function useWorkspaceFileTree<IconManifest>({
  filesVersion,
  loadIconManifest,
  rootPath,
}: UseWorkspaceFileTreeOptions<IconManifest>): WorkspaceFileTree<IconManifest> {
  const [tree, setTree] = useState<WorkspaceFileTreeNode[]>([]);
  const [icons, setIcons] = useState<IconManifest | null>(null);
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  const treeGeneration = useRef(0);

  useEffect(() => {
    let active = true;
    void loadIconManifest().then((manifest) => { if (active) setIcons(manifest); }).catch(() => undefined);
    return () => { active = false; };
  }, [loadIconManifest]);

  useEffect(() => {
    let active = true;
    const generation = treeGeneration.current + 1;
    treeGeneration.current = generation;
    setTree([]);
    setTreeError(null);
    if (!rootPath) return () => { active = false; };
    setTreeLoading(true);
    void readDirectory(rootPath)
      .then((entries) => {
        if (active && generation === treeGeneration.current) setTree(entries);
      })
      .catch((error: unknown) => {
        if (active && generation === treeGeneration.current) setTreeError(errorMessage(error));
      })
      .finally(() => {
        if (active && generation === treeGeneration.current) setTreeLoading(false);
      });
    return () => { active = false; };
  }, [filesVersion, rootPath]);

  const toggleFolder = useCallback(async (folder: WorkspaceFileTreeNode): Promise<void> => {
    if (folder.expanded) {
      setTree((nodes) => updateWorkspaceFileTreeNode(nodes, folder.path, (node) => ({ ...node, expanded: false })));
      return;
    }
    if (folder.children) {
      setTree((nodes) => updateWorkspaceFileTreeNode(nodes, folder.path, (node) => ({ ...node, expanded: true })));
      return;
    }

    const generation = treeGeneration.current;
    setTree((nodes) => updateWorkspaceFileTreeNode(nodes, folder.path, (node) => ({ ...node, loading: true })));
    try {
      const children = await readDirectory(folder.path);
      if (generation !== treeGeneration.current) return;
      setTree((nodes) => updateWorkspaceFileTreeNode(nodes, folder.path, (node) => ({
        ...node, loading: false, expanded: true, children,
      })));
    } catch {
      if (generation !== treeGeneration.current) return;
      showErrorToast("Couldn't open that folder. Try again.", `tree:${folder.path}`);
      setTree((nodes) => updateWorkspaceFileTreeNode(nodes, folder.path, (node) => ({ ...node, loading: false })));
    }
  }, []);

  return { icons, toggleFolder, tree, treeError, treeLoading };
}
