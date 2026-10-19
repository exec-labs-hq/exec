import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

export interface LibraryFile {
  name: string;
  path: string;
  relativePath: string;
  /** Filesystem modification time in Unix milliseconds. */
  updatedAt: number;
}

export interface LibraryFiles {
  files: LibraryFile[];
  truncated: boolean;
  /** Some folders or files could not be read. Available results remain usable. */
  unavailable: boolean;
}

/** Observe one owned checkout without creating a workspace or chat. */
export const listLibraryFiles = (args: {
  repositoryId: string;
  threadId?: string | null;
}): Promise<LibraryFiles> => isBrowserPreview
  ? Promise.resolve({ files: [], truncated: false, unavailable: false })
  : invokeFinite('library_list_files', {
    repository_id: args.repositoryId,
    thread_id: args.threadId ?? null,
  });
