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

export interface LibraryGeneration extends LibraryFile {
  id: string;
  draft: boolean;
  canvasId: string;
  /** The canvas's own title, for naming a file whose name is only a hash. */
  canvasTitle: string | null;
  durationMs: number | null;
  threadId: string | null;
}

export interface LibraryGenerations {
  generations: LibraryGeneration[];
  truncated: boolean;
  unavailable: boolean;
}

/** Generated image references from owned saved and draft Canvas manifests. */
export const listLibraryGenerations = (args: {
  repositoryId: string;
  threadId?: string | null;
}): Promise<LibraryGenerations> => isBrowserPreview
  ? Promise.resolve({ generations: [], truncated: false, unavailable: false })
  : invokeFinite('library_list_generations', {
    repository_id: args.repositoryId,
    thread_id: args.threadId ?? null,
  });
