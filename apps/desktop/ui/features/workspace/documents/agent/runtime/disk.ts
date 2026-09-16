import type { FileMetadata } from '../../../../../entities/workspace/model/file-metadata.js';
import {
  getFileMetadata,
  readWorkspaceFile,
} from '../../../../../platform/tauri/files/content.js';
import { errorMessage } from '../../../../../platform/tauri/operations.js';

/**
 * The reason to show, preferring the one native already wrote.
 *
 * A finite command rejects with a `ServiceError`, not an `Error`, so an
 * `instanceof` check alone silently discards copy that was reviewed for exactly
 * this moment - such as a file that changed on disk under the editor.
 */
export const failureCopy = (error: unknown, fallback: string): string => errorMessage(error, fallback);

/** Read the document from disk, or null when it cannot be taken as text. */
export async function readDocument(
  path: string,
): Promise<{ content: string; metadata: FileMetadata } | null> {
  try {
    // Metadata first. If the file changes between these reads, the metadata is
    // the stale half, so the next save is refused rather than overwriting a
    // change nobody has seen - the safe direction to be wrong in.
    const metadata = await getFileMetadata(path);
    if (metadata.mode !== 'editable') return null;
    const file = await readWorkspaceFile(path);
    return { content: file.content, metadata };
  } catch {
    return null;
  }
}
