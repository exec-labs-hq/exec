import { ResourceCache } from "@exec-studio/core/cache/resource";
import type {
  MediaHydrationAttachment,
  MediaHydrationOwner,
  MediaRecordSnapshot,
  ReplicaMediaPorts,
} from "../model/media-contracts.js";
import { rawKey } from "../model/media-key.js";
import { RAW_CACHE_MAX_BYTES, RAW_CACHE_MAX_ENTRIES } from "../model/media-policy.js";
import {
  ensureHashes,
  verifyHashes,
  verifyOrThrowHashes,
  type EnsureHost,
  type FailureEntry,
  type RawEntry,
} from "./media-ensure.js";
import { createMediaQueue, type QueueState } from "./media-queue.js";

type Entry = RawEntry | FailureEntry;

interface State extends QueueState {
  readonly account: string;
  readonly doc: object;
  readonly editor: object;
  readonly graph: object;
  readonly images: Map<string, Uint8Array>;
}

/**
 * ONE shared bounded owner per account Provider. Every attachment shares the raw cache, the
 * assembly reservation and the intake/queue/active limits; there is no per-hash registry.
 */
export function createMediaHydration(options: { fetch?: typeof fetch } = {}): MediaHydrationOwner {
  const states = new Map<string, State>();
  const installed = new WeakMap<Uint8Array, MediaRecordSnapshot>();
  const flushing = new Set<State>();
  let serial = 0;
  let flushScheduled = false;

  const cache = new ResourceCache<string, Entry>({
    maxEntries: RAW_CACHE_MAX_ENTRIES,
    maxWeight: RAW_CACHE_MAX_BYTES,
    weight: (value) => (value.kind === "raw" ? value.bytes.byteLength : 1),
    // Remove only the exact owned array from the original replica, including during retirement.
    dispose: (value, key) => {
      if (value.kind !== "raw") return;
      const state = states.get(value.attachmentId);
      if (!state) return;
      const hash = key.slice(key.indexOf("\u0000") + 1);
      try {
        const images = state.images;
        if (images.get(hash) === value.bytes) images.delete(hash);
      } catch {
        // The replica is already gone.
      }
    },
  });

  const fenced = (state: QueueState): boolean => {
    const own = states.get(state.id);
    try {
      const { ports } = state;
      return (
        !own ||
        !state.live ||
        !ports.isCurrent() ||
        ports.doc() !== own.doc ||
        ports.editor() !== own.editor ||
        ports.graph() !== own.graph ||
        ports.epochs().account !== own.account
      );
    } catch {
      return true;
    }
  };

  /** One invalidate + render per microtask batch; never per chunk. */
  const schedule = (state: State): void => {
    flushing.add(state);
    if (flushScheduled) return;
    flushScheduled = true;
    queueMicrotask(() => {
      flushScheduled = false;
      for (const next of [...flushing]) {
        flushing.delete(next);
        if (fenced(next)) continue;
        for (const renderer of next.ports.renderers()) renderer.invalidateAllPictures();
        next.ports.requestRender();
      }
    });
  };

  const queue = createMediaQueue({
    fetch: options.fetch,
    fenced,
    install: (task, buffer) => {
      const state = states.get(task.state.id);
      if (!state || !cache.set(rawKey(state.id, task.hash), { kind: "raw", attachmentId: state.id, bytes: buffer })) {
        return false;
      }
      installed.set(buffer, task.record);
      state.ports.images().set(task.hash, buffer);
      schedule(state);
      return true;
    },
    failure: (key) => {
      const entry = cache.peek(key);
      return entry?.kind === "failed" ? entry : undefined;
    },
    forget: (key) => {
      cache.delete(key);
    },
    remember: (state, key) => {
      cache.set(key, { kind: "failed", attachmentId: state.id, failedAt: performance.now() });
    },
  });

  /** Synchronous fence; physical release happens in each task's own settlement. */
  const fence = (state: State): Promise<void> => {
    state.live = false;
    for (const controller of state.controllers) controller.abort();
    queue.dropQueued(state);
    for (const [key, value] of [...cache.entries()]) if (value.attachmentId === state.id) cache.delete(key);
    states.delete(state.id);
    return Promise.allSettled([...state.tasks]).then(() => undefined);
  };

  return {
    attach(ports: ReplicaMediaPorts): MediaHydrationAttachment {
      serial += 1;
      const state: State = {
        id: `media-${serial}`,
        ports,
        account: ports.epochs().account,
        doc: ports.doc(),
        editor: ports.editor(),
        graph: ports.graph(),
        images: ports.images(),
        live: true,
        controllers: new Set(),
        tasks: new Set(),
      };
      states.set(state.id, state);
      const host: EnsureHost = {
        ports,
        live: () => state.live,
        fenced: () => fenced(state),
        peek: (hash) => {
          const entry = cache.peek(rawKey(state.id, hash));
          return entry?.kind === "raw" ? entry : undefined;
        },
        recordOf: (bytes) => installed.get(bytes),
        reinstall: (hash, entry) => {
          ports.images().set(hash, entry.bytes);
          schedule(state);
        },
        admit: (hash) => queue.admit(state, hash, true),
        wait: queue.wait,
      };
      return {
        demand(hash) {
          if (!state.live) return;
          const entry = cache.get(rawKey(state.id, hash));
          const images = ports.images();
          if (entry?.kind === "raw") {
            if (images.get(hash) === entry.bytes) return;
            if (!images.has(hash)) {
              images.set(hash, entry.bytes);
              schedule(state);
            }
            return;
          }
          if (images.has(hash) || fenced(state)) return;
          queue.admit(state, hash, false);
        },
        ensure: (hashes, signal) => ensureHashes(host, hashes, signal),
        verify: (hashes) => verifyHashes(host, hashes),
        verifyOrThrow: (hashes) => verifyOrThrowHashes(host, hashes),
        detach: () => fence(state),
      };
    },
    dispose(): Promise<void> {
      const pending = [...states.values()].map(fence);
      cache.clear();
      return Promise.allSettled(pending).then(() => undefined);
    },
  };
}
