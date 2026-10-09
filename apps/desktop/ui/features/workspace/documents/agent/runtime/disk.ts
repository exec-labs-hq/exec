import type { FileMetadata } from '../../../../../entities/workspace/model/file-metadata.js';
import {
  getFileMetadata,
  readWorkspaceFile,
} from '../../../../../platform/tauri/files/content.js';
import { isServiceError } from '../../../../../platform/tauri/client.js';
import { errorMessage } from '../../../../../platform/tauri/operations.js';
import { NAME_TAKEN_CODE } from '../../runtime/create-markdown-file.js';

/**
 * Reviewed copy for failures a person can act on, keyed by native error code.
 *
 * The renderer never shows backend text (see `GENERIC_FAILURE_MESSAGE`), so a
 * code worth explaining needs a sentence written for it here.
 */
const REVIEWED_COPY: ReadonlyMap<string, string> = new Map([
  [NAME_TAKEN_CODE, 'A file with this name already exists. Rename the document and try again.'],
]);

/** The reason to show: reviewed copy for a known code, otherwise the caller's fallback. */
export const failureCopy = (error: unknown, fallback: string): string =>
  (isServiceError(error) ? REVIEWED_COPY.get(error.code) : undefined) ?? errorMessage(error, fallback);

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
