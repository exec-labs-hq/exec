import { useEffect } from 'react';
import type { Editor } from '@exec-studio/core/editor';
import type { NodeMediaKind } from '@exec-studio/scene-graph';
import type { ProjectDoc } from '@exec-studio/sync';
import { on } from '../../../platform/tauri/events.js';
import {
  collectNonImageMedia,
  createDerivedMediaController,
  type DerivedMediaController,
} from './derived-media.js';

/**
 * Lazily subscribes to `studio://derived` and fills video/audio canvas nodes with their derived
 * poster (`poster-v1.jpg`) or waveform (`peaks-v1.png`) once ready.
 *
 * When a canvas has no video/audio media, attaches zero `studio://derived` listeners, makes zero
 * `studio_media_derive_status` calls, and creates zero timers (Law 3 & 4, C6).
 */
export function useDerivedMediaFills(
  projectId: string,
  project: ProjectDoc | null,
  editor: Editor | null,
): void {
  useEffect(() => {
    if (!project || !editor) return;

    let live = true;
    let controller: DerivedMediaController | null = null;
    let unlisten: (() => void) | undefined;
    let listening: Promise<void> | null = null;
    let flushScheduled = false;
    const seen = new Set<string>();
    const pendingFresh = new Map<string, NodeMediaKind>();

    const flushFresh = () => {
      flushScheduled = false;
      if (!live || pendingFresh.size === 0 || !listening) return;
      const batch = new Map(pendingFresh);
      pendingFresh.clear();
      void listening.then(() => {
        if (live) void controller?.reconcile(batch);
      });
    };

    const ensureActive = (targets: Map<string, NodeMediaKind>) => {
      if (!live || targets.size === 0) return;
      let added = false;
      for (const [hash, kind] of targets) {
        const key = `${kind}:${hash}`;
        if (!seen.has(key)) {
          seen.add(key);
          pendingFresh.set(hash, kind);
          added = true;
        }
      }
      if (!controller) {
        controller = createDerivedMediaController({ projectId, project, editor });
      }
      if (!listening) {
        listening = on('studio://derived', (event) => {
          if (live) controller?.onDerivedEvent(event);
        }).then(
          (stop) => {
            if (live) unlisten = stop;
            else stop();
          },
          () => {
            // Event stream unavailable (e.g. browser preview); reconcile still handles ready items.
          },
        );
      }
      if (added && !flushScheduled) {
        flushScheduled = true;
        queueMicrotask(flushFresh);
      }
    };

    const sync = () => {
      const targets = collectNonImageMedia(project);
      if (targets.size > 0) ensureActive(targets);
    };

    sync();
    project.media.observe(sync);

    return () => {
      live = false;
      pendingFresh.clear();
      project.media.unobserve(sync);
      unlisten?.();
      controller?.dispose();
    };
  }, [projectId, project, editor]);
}
