/**
 * Watching one document change under an agent, so the page fills in as it is
 * written rather than all at once at the end.
 *
 * A turn hands the file to the agent and takes it back when the turn ends. That
 * is the whole contract, and it says nothing about how long the agent takes:
 * a document worth asking for usually means reading, searching, and several
 * writes over minutes. A person watching an unchanged page for that long has no
 * way to tell working from hung, and kills turns that were about to succeed.
 *
 * This does not stream the agent's output. It reports what is genuinely on
 * disk, at the granularity the agent actually writes, which is the only version
 * of progress that is true. A half-written file is never shown: the prompt asks
 * for an atomic rename, and a document that does not read back as text is
 * skipped until the next poll rather than displayed as garbage.
 *
 * Polling, not a filesystem watcher, because one file for the length of one
 * turn is the entire scope. A recursive native watcher would be a subscription
 * to keep alive, drain, and tear down correctly for a signal a stat call
 * already gives us.
 */
import { getFileMetadata, readWorkspaceFile } from '../../shared/ipc.js';
import type { FileMetadata } from '../workspace-model.js';

/** Often enough to feel live, rare enough to be one stat call per second. */
const POLL_INTERVAL_MS = 1_000;

export interface DocumentWrite {
  content: string;
  metadata: FileMetadata;
}

/**
 * Report each new version of `path` until the returned function is called.
 *
 * `baseline` is the version already on screen, so an unchanged file reports
 * nothing. Only changes are reported, and never the same version twice.
 */
export function watchDocumentWrites(
  path: string,
  baseline: FileMetadata,
  onWrite: (write: DocumentWrite) => void,
): () => void {
  let seenModifiedAt = baseline.modifiedAt;
  let seenSize = baseline.size;
  let stopped = false;
  // One read at a time. A slow read must not stack up behind the interval and
  // deliver stale versions after newer ones.
  let reading = false;

  const poll = async (): Promise<void> => {
    if (reading || stopped) return;
    reading = true;
    try {
      const metadata = await getFileMetadata(path);
      if (stopped) return;
      if (metadata.modifiedAt === seenModifiedAt && metadata.size === seenSize) return;
      if (metadata.mode !== 'editable') {
        // The agent may have replaced the file with something the editor cannot
        // open. That is a real outcome, but it is the end of the turn's problem
        // to report, not a progress update. Stay quiet and let it decide.
        return;
      }
      const file = await readWorkspaceFile(path);
      if (stopped) return;
      // Claimed only once the bytes are in hand, so a failed read is retried on
      // the next tick instead of being remembered as already seen.
      seenModifiedAt = metadata.modifiedAt;
      seenSize = metadata.size;
      onWrite({ content: file.content, metadata });
    } catch {
      // A file mid-rename, briefly absent, or momentarily unreadable is the
      // normal state of a file being written. The next tick sees the result.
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
