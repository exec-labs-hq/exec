import {
  MediaEnsureError,
  type MediaRecordSnapshot,
  type ReplicaMediaPorts,
} from "../model/media-contracts.js";
import { RAW_CACHE_MAX_BYTES, RAW_CACHE_MAX_ENTRIES, sameRecord } from "../model/media-policy.js";

export interface RawEntry {
  readonly kind: "raw";
  readonly attachmentId: string;
  readonly bytes: Uint8Array;
}

export interface FailureEntry {
  readonly kind: "failed";
  readonly attachmentId: string;
  readonly failedAt: number;
}

/** One admitted key. `deadlineAt` is captured ONCE at intake and never recomputed. */
export interface Intake {
  readonly key: string;
  readonly hash: string;
  readonly record: MediaRecordSnapshot;
  readonly deadlineAt: number;
  /** The session epoch at intake; compared after every await. */
  readonly open: number;
  readonly done: Promise<boolean>;
  readonly settle: (ok: boolean) => void;
}

/** What `ensure` / `verify` may ask of one attachment; no registry, no pin. */
export interface EnsureHost {
  readonly ports: ReplicaMediaPorts;
  live(): boolean;
  fenced(): boolean;
  /** The cache's raw entry for this attachment and hash; does not touch recency. */
  peek(hash: string): RawEntry | undefined;
  /** The record snapshot captured when `bytes` were installed. */
  recordOf(bytes: Uint8Array): MediaRecordSnapshot | undefined;
  reinstall(hash: string, entry: RawEntry): void;
  /** Force admission (ignores the failure retry gate); null when the intake is full. */
  admit(hash: string): Intake | null;
  wait(signal?: AbortSignal): Promise<void>;
}

/**
 * Synchronous, no await, bounded by the caller array. A hash is current only when this cache
 * owns the very array installed in the replica images and the record still equals the captured
 * snapshot field by field. Returns the not-current hashes (empty means exact).
 */
export function verifyHashes(host: EnsureHost, hashes: readonly string[]): string[] {
  const distinct = new Set(hashes);
  if (!host.live() || host.fenced()) return [...distinct];
  const images = host.ports.images();
  const stale: string[] = [];
  for (const hash of distinct) {
    const entry = host.peek(hash);
    if (!entry || images.get(hash) !== entry.bytes || !sameRecord(host.recordOf(entry.bytes), host.ports.media(hash))) {
      stale.push(hash);
    }
  }
  return stale;
}

export function verifyOrThrowHashes(host: EnsureHost, hashes: readonly string[]): void {
  const stale = verifyHashes(host, hashes);
  if (stale.length > 0) throw new MediaEnsureError("evicted", new Set(hashes).size, stale, stale.length);
}

function settled(done: Promise<boolean>, signal?: AbortSignal): Promise<boolean | null> {
  return new Promise((resolve) => {
    signal?.addEventListener("abort", () => resolve(null), { once: true });
    void done.then(resolve);
  });
}

/**
 * Exact simultaneous residency: a set that cannot be resident together is refused before any
 * fetch (capacity); otherwise hydrate sequentially under the LRU and verify every hash at the
 * end. An evicted hash is a refusal, never a success. No pin, no retry loop, no registry.
 */
export async function ensureHashes(
  host: EnsureHost,
  hashes: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  const distinct = [...new Set(hashes)];
  const required = distinct.length;
  const aborted = () => new MediaEnsureError("aborted", required, []);
  if (signal?.aborted || !host.live()) throw aborted();
  const missing: string[] = [];
  let total = 0;
  for (const hash of distinct) {
    const record = host.ports.media(hash);
    if (record && record.kind === "image") total += record.bytes;
    else missing.push(hash);
  }
  if (missing.length > 0) throw new MediaEnsureError("failed", required, missing, missing.length);
  if (total > RAW_CACHE_MAX_BYTES || required > RAW_CACHE_MAX_ENTRIES) {
    throw new MediaEnsureError("capacity", required, []);
  }
  const failed: string[] = [];
  for (const hash of distinct) {
    if (signal?.aborted || !host.live()) throw aborted();
    const entry = host.peek(hash);
    if (entry) {
      if (host.ports.images().get(hash) !== entry.bytes) host.reinstall(hash, entry);
      continue;
    }
    let task = host.admit(hash);
    while (!task) {
      await host.wait(signal);
      if (signal?.aborted || !host.live()) throw aborted();
      task = host.admit(hash);
    }
    const finished = await settled(task.done, signal);
    if (finished === null) throw aborted();
    if (!finished) failed.push(hash);
  }
  if (failed.length > 0) throw new MediaEnsureError("failed", required, failed, failed.length);
  const stale = verifyHashes(host, distinct);
  if (stale.length > 0) throw new MediaEnsureError("evicted", required, stale, stale.length);
}
