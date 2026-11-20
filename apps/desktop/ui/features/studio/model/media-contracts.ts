import { ENSURE_FAILED_LIST_MAX } from "./media-policy.js";

export type MediaKind = "image" | "video" | "audio";
export type MediaSource = "imported" | "generated" | "derived";

/** A validated, immutable copy of one replica `project.media` record. */
export interface MediaRecordSnapshot {
  readonly kind: MediaKind;
  readonly hash: string;
  readonly ext: string;
  readonly mime: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly source: MediaSource;
  readonly durationMs?: number;
  readonly fps?: number;
  readonly hasAudio?: boolean;
  readonly codec?: string;
  readonly rotation?: number;
  readonly vfr?: boolean;
  readonly bitrateKbps?: number;
}

/** Everything one replica lends the owner; every member is read again after every await. */
export interface ReplicaMediaPorts {
  readonly projectId: string;
  /** FULL canonical record from the replica project.media Y.Map, validated, immutable copy. */
  media(hash: string): MediaRecordSnapshot | undefined;
  /** editor.graph.images, re-read after every await. */
  images(): Map<string, Uint8Array>;
  /** editor.graph identity. */
  graph(): object;
  /** Current replica ProjectDoc identity (the session `project`). */
  doc(): object;
  /** Editor identity. */
  editor(): object;
  /** account = Provider props.accountKey (captured); open = session `epoch`. */
  epochs(): { account: string; open: number };
  /** The existing session isCurrent (live, not cleanup, ready). */
  isCurrent(): boolean;
  renderers(): readonly { invalidateAllPictures(): void }[];
  requestRender(): void;
}

export type MediaEnsureReason = "capacity" | "evicted" | "failed" | "aborted";

/** The only user-facing export failure copy; counts are numerals, never per-hash text. */
export function ensureCopy(reason: MediaEnsureReason, failedCount: number, requiredCount: number): string {
  switch (reason) {
    case "failed":
      return `${failedCount} of ${requiredCount} images could not be loaded, so the export was not created. Try again.`;
    case "evicted":
      return `${failedCount} of ${requiredCount} images were released before the export could use them, so it was not created. Try again.`;
    case "capacity":
      return `These ${requiredCount} images are too large to export together. Export fewer images at once.`;
    case "aborted":
      return "The export was cancelled.";
  }
}

export class MediaEnsureError extends Error {
  readonly reason: MediaEnsureReason;
  readonly requiredCount: number;
  readonly failedCount: number;
  /** At most ENSURE_FAILED_LIST_MAX hashes. */
  readonly failed: readonly string[];
  readonly copy: string;
  constructor(reason: MediaEnsureReason, requiredCount: number, failed: readonly string[], failedCount = failed.length) {
    const copy = ensureCopy(reason, failedCount, requiredCount);
    super(copy);
    this.name = "MediaEnsureError";
    this.reason = reason;
    this.requiredCount = requiredCount;
    this.failedCount = failedCount;
    this.failed = failed.slice(0, ENSURE_FAILED_LIST_MAX);
    this.copy = copy;
  }
}

export interface MediaHydrationAttachment {
  /** O(1) per reached image fill per frame. */
  demand(hash: string): void;
  /** Resolves only after the same exact check as verify passes. */
  ensure(hashes: readonly string[], signal?: AbortSignal): Promise<void>;
  /** MANDATORY, synchronous; returns the not-current hashes (empty means exact). */
  verify(hashes: readonly string[]): readonly string[];
  /** Throws MediaEnsureError("evicted") when verify is non-empty. */
  verifyOrThrow(hashes: readonly string[]): void;
  /** Synchronous fence + abort + delete this attachment's cache entries; NEVER rejects. */
  detach(): Promise<void>;
}

export interface MediaHydrationOwner {
  attach(ports: ReplicaMediaPorts): MediaHydrationAttachment;
  /** Synchronous fence of every attachment + clear of the cache; NEVER rejects; the owner stays usable. */
  dispose(): Promise<void>;
}
