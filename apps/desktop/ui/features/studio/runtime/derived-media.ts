import type { Editor } from '@exec-studio/core/editor';
import { derivedFillKey, type NodeMediaKind } from '@exec-studio/scene-graph';
import type { ProjectDoc } from '@exec-studio/sync';
import {
  STUDIO_MEDIA_DERIVE_STATUS_MAX_HASHES,
  fetchDerivedMediaImage,
  studioMediaDeriveStatus,
  type FetchDerivedImageArgs,
  type StudioDerivedEvent,
  type StudioDerivedImageFile,
  type StudioMediaDeriveStatusResult,
} from '../../../platform/tauri/studio/media.js';
import { snapshotMediaRecord } from '../model/media-policy.js';
import { BoundedByteCache } from './bounded-byte-cache.js';

const DERIVED_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const DERIVED_CACHE_MAX_ENTRIES = 256;

export function derivedFileForKind(kind: NodeMediaKind): StudioDerivedImageFile {
  return kind === 'video' ? 'poster-v1.jpg' : 'peaks-v1.png';
}

export function collectNonImageMedia(project: ProjectDoc): Map<string, NodeMediaKind> {
  const result = new Map<string, NodeMediaKind>();
  for (const [hash, entry] of project.media) {
    const record = snapshotMediaRecord(hash, entry);
    if (record && (record.kind === 'video' || record.kind === 'audio')) {
      result.set(hash, record.kind);
    }
  }
  return result;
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
  reconcile(targets: ReadonlyMap<string, NodeMediaKind>): Promise<void>;
  onDerivedEvent(event: StudioDerivedEvent): void;
  dispose(): void;
}

/**
 * Hydrates derived poster (`poster-v1.jpg`) and waveform (`peaks-v1.png`) fills into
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

  const isCurrent = (captured: number, hash: string, kind: NodeMediaKind): boolean => {
    if (disposed || captured !== epoch) return false;
    const record = snapshotMediaRecord(hash, deps.project.media.get(hash));
    return record?.kind === kind;
  };

  const repaint = () => {
    for (const renderer of deps.editor.canvasRenderers) {
      renderer.invalidateAllPictures();
    }
    deps.editor.requestRender();
  };

  const hydrate = (hash: string, kind: NodeMediaKind): void => {
    if (disposed) return;
    const fillKey = derivedFillKey(hash, kind);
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
      file: derivedFileForKind(kind),
      signal: controller.signal,
    })
      .then((bytes) => {
        if (!isCurrent(captured, hash, kind)) return;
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
    async reconcile(targets) {
      const pending: Array<[string, NodeMediaKind]> = [];
      for (const [hash, kind] of targets) {
        const fillKey = derivedFillKey(hash, kind);
        if (!cache.peek(fillKey) && !inFlight.has(fillKey)) {
          pending.push([hash, kind]);
        }
      }
      const captured = epoch;
      for (let i = 0; i < pending.length; i += STUDIO_MEDIA_DERIVE_STATUS_MAX_HASHES) {
        if (disposed || captured !== epoch) return;
        const slice = pending.slice(i, i + STUDIO_MEDIA_DERIVE_STATUS_MAX_HASHES);
        let statuses: StudioMediaDeriveStatusResult;
        try {
          statuses = await queryStatus({
            project_id: deps.projectId,
            hashes: slice.map(([hash]) => hash),
          });
        } catch {
          return;
        }
        if (disposed || captured !== epoch) return;
        for (const [hash, kind] of slice) {
          const entry = statuses[hash];
          const ready = kind === 'video' ? entry?.poster === 'ready' : entry?.peaks === 'ready';
          if (ready) hydrate(hash, kind);
        }
      }
    },
    onDerivedEvent(event) {
      if (disposed || event.projectId !== deps.projectId || event.state !== 'ready') return;
      const record = snapshotMediaRecord(event.hash, deps.project.media.get(event.hash));
      if (!record) return;
      if (record.kind === 'video' && event.recipe === 'poster-v1') hydrate(event.hash, 'video');
      else if (record.kind === 'audio' && event.recipe === 'peaks-v1') hydrate(event.hash, 'audio');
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
