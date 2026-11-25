import { computeImageHash } from "@exec-studio/scene-graph/images";
import { mediaRangeFetch } from "../../../platform/tauri/studio/media-range.js";
import type { MediaRecordSnapshot } from "../model/media-contracts.js";
import { RANGE_MAX_BYTES } from "../model/media-policy.js";

/** A fence or record change observed between two awaits; the partial buffer is discarded. */
export class MediaFencedError extends Error {
  constructor() {
    super("Canvas image request is no longer current.");
    this.name = "MediaFencedError";
  }
}

export interface DownloadArgs {
  readonly projectId: string;
  readonly record: MediaRecordSnapshot;
  /** The ONE signal of this image task; one timer for the original intake deadline aborts it. */
  readonly signal: AbortSignal;
  /** Exact-size assembly buffer, reserved by the owner before the first request. */
  readonly buffer: Uint8Array;
  /** Fence tuple + full record equality, checked after EVERY await. */
  readonly current: () => boolean;
  readonly fetch?: typeof fetch;
}

/**
 * Sequential ranges of at most RANGE_MAX_BYTES into `buffer`, never parallel for one image.
 * Every range and every body read shares `signal`, so the remaining admission budget only
 * shrinks. The assembled bytes are verified against the content hash before returning; the hash
 * is synchronous, so no await separates it from the caller's final fence check.
 */
export async function downloadMediaImage(args: DownloadArgs): Promise<void> {
  const { record, buffer, signal, current } = args;
  if (record.kind !== "image") throw new Error("Only image media can be hydrated.");
  if (buffer.byteLength !== record.bytes) throw new Error("Canvas image buffer does not match its record.");
  let start = 0;
  while (start < record.bytes) {
    const endInclusive = Math.min(start + RANGE_MAX_BYTES, record.bytes) - 1;
    const range = await mediaRangeFetch(
      { projectId: args.projectId, hash: record.hash, ext: record.ext, start, endInclusive, signal },
      args.fetch,
    );
    if (!current()) throw new MediaFencedError();
    if (range.total !== record.bytes) throw new Error("Canvas image size does not match its record.");
    buffer.set(range.bytes, start);
    start = endInclusive + 1;
  }
  if (computeImageHash(buffer) !== record.hash) throw new Error("Canvas image does not match its content.");
}
