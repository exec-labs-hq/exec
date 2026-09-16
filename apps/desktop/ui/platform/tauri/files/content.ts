import type { FileChunk, FileContents, FileSearchPage } from '../../../entities/workspace/model/files.js';
import type { FileMetadata } from '../../../entities/workspace/model/file-metadata.js';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';
import { getMockFiles, getMockWorkspace } from './preview.js';

export const getFileMetadata = async (path: string): Promise<FileMetadata> => {
  if (!isBrowserPreview) return invokeFinite<FileMetadata>('get_file_metadata', { path });
  const file = (await getMockFiles()).find((item) => item.path === path);
  return {
    path,
    name: file?.name ?? 'File',
    size: file?.content?.length ?? 0,
    modifiedAt: Date.now(),
    language: file?.badge === 'ts' ? 'typescript' : 'plaintext',
    contentKind: 'text',
    mode: 'editable',
  };
};

export const readWorkspaceFile = async (path: string): Promise<FileContents> => {
  if (!isBrowserPreview) return invokeFinite<FileContents>('read_file', { path });
  const file = (await getMockFiles()).find((item) => item.path === path);
  return {
    content: file?.content ?? '',
    language: file?.badge === 'ts' ? 'typescript' : 'plaintext',
    readOnly: false,
  };
};

/** Write a new Markdown document into the active native worktree. */
export const createMarkdownWorkspaceFile = async (
  threadId: string,
  title: string,
  content: string,
): Promise<FileMetadata> => {
  if (!isBrowserPreview) {
    return invokeFinite<FileMetadata>('create_markdown_file', { thread_id: threadId, title, content });
  }
  const workspace = await getMockWorkspace();
  const thread = workspace.threads.find((item) => item.id === threadId);
  if (!thread) throw new Error('The active workspace is unavailable.');
  const name = title.toLowerCase().endsWith('.md') ? title : `${title}.md`;
  return {
    path: `${thread.worktreePath}/${name}`,
    name,
    size: content.length,
    modifiedAt: Date.now(),
    language: 'markdown',
    contentKind: 'text',
    mode: 'editable',
  };
};

/** Persist a Markdown document's visible title as its filename. */
export const renameMarkdownWorkspaceFile = (
  threadId: string,
  path: string,
  title: string,
): Promise<FileMetadata> => {
  if (!isBrowserPreview) {
    return invokeFinite<FileMetadata>('rename_markdown_file', { thread_id: threadId, path, title });
  }
  const extension = path.match(/\.[^.]+$/)?.[0] ?? '.md';
  const name = title.endsWith(extension) ? title : `${title}${extension}`;
  return Promise.resolve({
    path: `${path.slice(0, path.length - path.split('/').at(-1)!.length)}${name}`,
    name,
    size: 0,
    modifiedAt: Date.now(),
    language: 'markdown',
    contentKind: 'text',
    mode: 'editable',
  });
};

/** Restore Markdown even where an ordinary write would be refused. */
export const restoreMarkdownWorkspaceFile = (
  threadId: string,
  path: string,
  content: string,
): Promise<FileMetadata> =>
  isBrowserPreview
    ? getFileMetadata(path)
    : invokeFinite<FileMetadata>('restore_markdown_file', { thread_id: threadId, path, content });

export const readWorkspaceFileRange = (
  path: string,
  offset: number,
  maxBytes = 512 * 1024,
): Promise<FileChunk> =>
  isBrowserPreview
    ? Promise.resolve({ offset, nextOffset: offset, content: '', eof: true })
    : invokeFinite('read_file_range', { path, offset, max_bytes: maxBytes });

export const searchLargeWorkspaceFile = (
  path: string,
  query: string,
  cursor = 0,
  limit = 50,
): Promise<FileSearchPage> =>
  isBrowserPreview
    ? Promise.resolve({ matches: [] })
    : invokeFinite('search_large_file', { path, query, cursor, limit });

export const writeWorkspaceFile = (
  path: string,
  content: string,
  expectedModifiedAt?: number,
): Promise<FileMetadata> =>
  isBrowserPreview
    ? getFileMetadata(path)
    : invokeFinite('write_file', { path, content, expected_modified_at: expectedModifiedAt });
