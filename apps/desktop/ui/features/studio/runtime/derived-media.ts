import type { Editor } from '@exec-studio/core/editor';
import { derivedFillKey } from '@exec-studio/scene-graph';
import type { ProjectDoc } from '@exec-studio/sync';
import {
  STUDIO_MEDIA_DERIVE_STATUS_MAX_HASHES,
  fetchDerivedMediaImage,
  studioMediaDeriveStatus,
  type FetchDerivedImageArgs,
  type StudioDerivedEvent,
  type StudioMediaDeriveStatusResult,
} from '../../../platform/tauri/studio/media.js';
import { snapshotMediaRecord } from '../model/media-policy.js';
import { BoundedByteCache } from './bounded-byte-cache.js';

const DERIVED_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const DERIVED_CACHE_MAX_ENTRIES = 256;

export function collectVideoHashes(project: ProjectDoc): string[] {
  const hashes: string[] = [];
  for (const [hash, entry] of project.media) {
    if (snapshotMediaRecord(hash, entry)?.kind === 'video') hashes.push(hash);
  }
  return hashes;
}

export interface DerivedMediaControllerDeps {
  readonly projectId: string;
  readonly project: ProjectDoc;
  readonly editor: Editor;
  readonly fetchDerived?: (args: FetchDerivedImageArgs) => Promise<Uint8Array>;
  readonly queryStatus?: (args: {
    project_id: string;
    hashes: string[];
  }) => Promise<StudioMediaDeriveStatusResult>;
}

export interface DerivedMediaController {
  reconcile(hashes: Iterable<string>): Promise<void>;
  onDerivedEvent(event: StudioDerivedEvent): void;
  dispose(): void;
}

/**
 * Hydrates derived video poster (`poster-v1.jpg`) fills into
 * `editor.graph.images` under a byte-capped cache with deterministic epoch/abort cleanup.
 */
export function createDerivedMediaController(deps: DerivedMediaControllerDeps): DerivedMediaController {
  const fetchDerived = deps.fetchDerived ?? fetchDerivedMediaImage;
  const queryStatus = deps.queryStatus ?? studioMediaDeriveStatus;
  const inFlight = new Map<string, AbortController>();
  let epoch = 0;
  let disposed = false;

  const cache = new BoundedByteCache<string, Uint8Array>({
    maxEntries: DERIVED_CACHE_MAX_ENTRIES,
    maxWeight: DERIVED_CACHE_MAX_BYTES,
    weight: (bytes) => bytes.byteLength,
    dispose: (bytes, fillKey) => {
      if (deps.editor.graph.images.get(fillKey) === bytes) {
        deps.editor.graph.images.delete(fillKey);
      }
    },
  });

  const isCurrent = (captured: number, hash: string): boolean => {
    if (disposed || captured !== epoch) return false;
    const record = snapshotMediaRecord(hash, deps.project.media.get(hash));
    return record?.kind === 'video';
  };

  const repaint = () => {
    for (const renderer of deps.editor.canvasRenderers) {
      renderer.invalidateAllPictures();
    }
    deps.editor.requestRender();
  };

  const hydrate = (hash: string): void => {
    if (disposed) return;
    const fillKey = derivedFillKey(hash, 'video');
    const cached = cache.get(fillKey);
    if (cached) {
      if (deps.editor.graph.images.get(fillKey) !== cached) {
        deps.editor.graph.images.set(fillKey, cached);
        repaint();
      }
      return;
    }
    if (inFlight.has(fillKey)) return;
    const captured = epoch;
    const controller = new AbortController();
    inFlight.set(fillKey, controller);
    void fetchDerived({
      projectId: deps.projectId,
      hash,
      file: 'poster-v1.jpg',
      signal: controller.signal,
    })
      .then((bytes) => {
        if (!isCurrent(captured, hash)) return;
        if (!cache.set(fillKey, bytes)) return;
        deps.editor.graph.images.set(fillKey, bytes);
        repaint();
      })
      .catch(() => {
        // Derived preview fetch failures are non-fatal; placeholder fill stays visible.
      })
      .finally(() => {
        if (inFlight.get(fillKey) === controller) inFlight.delete(fillKey);
      });
  };

  return {
    async reconcile(hashes) {
      const pending: string[] = [];
      for (const hash of hashes) {
        const fillKey = derivedFillKey(hash, 'video');
        if (!cache.peek(fillKey) && !inFlight.has(fillKey)) pending.push(hash);
      }
      const captured = epoch;
      for (let i = 0; i < pending.length; i += STUDIO_MEDIA_DERIVE_STATUS_MAX_HASHES) {
        if (disposed || captured !== epoch) return;
        const slice = pending.slice(i, i + STUDIO_MEDIA_DERIVE_STATUS_MAX_HASHES);
        let statuses: StudioMediaDeriveStatusResult;
        try {
          statuses = await queryStatus({
            project_id: deps.projectId,
            hashes: slice,
          });
        } catch {
          return;
        }
        if (disposed || captured !== epoch) return;
        for (const hash of slice) {
          if (statuses[hash]?.poster === 'ready') hydrate(hash);
        }
      }
    },
    onDerivedEvent(event) {
      if (disposed || event.projectId !== deps.projectId || event.state !== 'ready') return;
      const record = snapshotMediaRecord(event.hash, deps.project.media.get(event.hash));
      if (record?.kind === 'video' && event.recipe === 'poster-v1') hydrate(event.hash);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      epoch += 1;
      for (const controller of inFlight.values()) controller.abort();
      inFlight.clear();
      cache.clear();
    },
  };
}
