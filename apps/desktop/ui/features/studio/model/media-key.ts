import type { MediaRecordSnapshot } from "./media-contracts.js";

/** Per-frame fast-path key: one attachment's bytes for one hash. No JSON, no record read. */
export function rawKey(attachmentId: string, hash: string): string {
  return `${attachmentId}\u0000${hash}`;
}

/**
 * In-flight de-duplication and failure-sentinel key. Every identity field participates, so a
 * change in mime, width, height or source is a different key and retries immediately.
 */
export function fullKey(
  epochs: { account: string; open: number },
  projectId: string,
  record: MediaRecordSnapshot,
): string {
  return JSON.stringify([
    epochs.account,
    projectId,
    epochs.open,
    record.kind,
    record.hash,
    record.ext,
    record.mime,
    record.bytes,
    record.width,
    record.height,
    record.source,
  ]);
}
