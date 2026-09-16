/**
 * Watches one document while a document-agent turn owns its write lifecycle.
 *
 * The renderer observes only durable file versions. It neither streams agent
 * output nor lets overlapping polls publish stale content after a newer read.
 */
import type { FileMetadata } from '../../../../entities/workspace/model/file-metadata.js';
import { getFileMetadata, readWorkspaceFile } from '../../../../platform/tauri/files/content.js';

/** Often enough to feel live, rare enough to be one stat call per second. */
const POLL_INTERVAL_MS = 1_000;

export interface DocumentWrite {
  content: string;
  metadata: FileMetadata;
}

/**
 * Report each new editable version of `path` until the returned function runs.
 *
 * A failed or transient read is deliberately not remembered, so the next poll
 * can retry the durable file state without publishing a partial result.
 */
export function watchDocumentWrites(
  path: string,
  baseline: FileMetadata,
  onWrite: (write: DocumentWrite) => void,
): () => void {
  let seenModifiedAt = baseline.modifiedAt;
  let seenSize = baseline.size;
  let stopped = false;
  let reading = false;

  const poll = async (): Promise<void> => {
    if (reading || stopped) return;
    reading = true;
    try {
      const metadata = await getFileMetadata(path);
      if (stopped) return;
      if (metadata.modifiedAt === seenModifiedAt && metadata.size === seenSize) return;
      if (metadata.mode !== 'editable') return;
      const file = await readWorkspaceFile(path);
      if (stopped) return;
      seenModifiedAt = metadata.modifiedAt;
      seenSize = metadata.size;
      onWrite({ content: file.content, metadata });
    } catch {
      // A file being atomically replaced can be briefly unavailable. Retry on
      // the next bounded poll instead of publishing an error as content.
    } finally {
      reading = false;
    }
  };

  const timer = window.setInterval(() => void poll(), POLL_INTERVAL_MS);
  return () => {
    stopped = true;
    window.clearInterval(timer);
  };
}
