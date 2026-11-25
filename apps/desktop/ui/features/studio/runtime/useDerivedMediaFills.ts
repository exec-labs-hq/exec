import { useEffect } from 'react';
import type { Editor } from '@exec-studio/core/editor';
import type { ProjectDoc } from '@exec-studio/sync';
import { on } from '../../../platform/tauri/events.js';
import {
  collectVideoHashes,
  createDerivedMediaController,
  type DerivedMediaController,
} from './derived-media.js';

/**
 * Lazily loads poster fills for Canvas video nodes. A project without video media
 * needs no derived-media listener or status query.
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
    const pendingFresh = new Set<string>();

    const flushFresh = () => {
      flushScheduled = false;
      if (!live || pendingFresh.size === 0 || !listening) return;
      const batch = [...pendingFresh];
      pendingFresh.clear();
      void listening.then(() => {
        if (live) void controller?.reconcile(batch);
      });
    };

    const ensureActive = (hashes: string[]) => {
      if (!live || hashes.length === 0) return;
      let added = false;
      for (const hash of hashes) {
        if (!seen.has(hash)) {
          seen.add(hash);
          pendingFresh.add(hash);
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
      ensureActive(collectVideoHashes(project));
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
