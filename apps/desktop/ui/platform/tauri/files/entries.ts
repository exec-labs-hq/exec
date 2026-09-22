import type { FileNode } from '../../../entities/workspace/model/files.js';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';
import { getMockFiles } from './preview.js';

export const readDirectory = (path: string): Promise<FileNode[]> =>
  isBrowserPreview ? getMockFiles() : invokeFinite<FileNode[]>('read_dir', { path });

/** Resolve a Markdown file reference inside one active worktree, never from a machine path. */
export const resolveWorkspaceFileLink = (
  threadId: string,
  relativePath: string,
): Promise<FileNode | null> =>
  isBrowserPreview
    ? Promise.resolve(null)
    : invokeFinite<FileNode | null>('resolve_workspace_file_link', {
      thread_id: threadId,
      relative_path: relativePath,
    });

/** Create exactly one item beneath the supplied active-worktree folder. */
export const createWorkspaceEntry = (
  threadId: string,
  parentPath: string,
  name: string,
  kind: FileNode['kind'],
): Promise<FileNode> =>
  isBrowserPreview
    ? Promise.resolve({ name, path: `${parentPath.replace(/\/$/, '')}/${name}`, kind })
    : invokeFinite<FileNode>('create_workspace_entry', {
      thread_id: threadId,
      parent_path: parentPath,
      name,
      kind,
    });

/** Rename exactly one item in the active worktree without replacing another item. */
export const renameWorkspaceEntry = (
  threadId: string,
  path: string,
  name: string,
): Promise<FileNode> =>
  isBrowserPreview
    ? Promise.resolve({
      name,
      path: `${path.slice(0, path.length - (path.split('/').at(-1)?.length ?? 0))}${name}`,
      kind: 'file',
    })
    : invokeFinite<FileNode>('rename_workspace_entry', { thread_id: threadId, path, name });

/** Copy an operating-system file reference, suitable for Finder paste. */
export const copyWorkspaceEntry = (threadId: string, path: string): Promise<void> =>
  isBrowserPreview
    ? Promise.resolve()
    : invokeFinite('copy_workspace_entry', { thread_id: threadId, path });

/** Move an active-worktree item to the operating system Trash. */
export const trashWorkspaceEntry = (threadId: string, path: string): Promise<void> =>
  isBrowserPreview
    ? Promise.resolve()
    : invokeFinite('trash_workspace_entry', { thread_id: threadId, path });

/** Reveal an active-worktree item without accepting an arbitrary machine path. */
export const revealWorkspaceEntry = (threadId: string, path: string): Promise<void> =>
  isBrowserPreview
    ? Promise.resolve()
    : invokeFinite('reveal_workspace_entry', { thread_id: threadId, path });
