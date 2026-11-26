import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import { projectDocFrom, type ProjectDoc } from '@exec-studio/sync';
import { showErrorToast } from '../../../../components/toast.js';
import { on } from '../../../../platform/tauri/events.js';
import { studioPopoutReturn } from '../../../../platform/tauri/studio/popout.js';
import { studioProjectClose, studioProjectOpen } from '../../../../platform/tauri/studio/projects.js';
import type { PlayerPopoutPayload } from '../../runtime/popout-payload.js';
import { decode } from '../../runtime/project-bytes.js';

export type ReadOnlyTimelineReplica = ReturnType<typeof useReadOnlyTimelineReplica>;

/**
 * A read-only copy of the canvas's timeline for a viewer. Only a viewer that owns its window (the
 * pop-out) answers close requests and returns itself; a preview tab is closed or detached by the
 * workspace, which already handles that.
 */
export function useReadOnlyTimelineReplica(payload: PlayerPopoutPayload, windowed: boolean) {
  const clientId = useMemo(() => `player_${crypto.randomUUID()}`, []);
  const project = useMemo<ProjectDoc>(() => projectDocFrom(new Y.Doc()), []);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const returningRef = useRef(false);
  const openedRef = useRef(false);

  const closeAndReturn = useCallback(async () => {
    if (returningRef.current) return;
    returningRef.current = true;
    try {
      if (openedRef.current) {
        openedRef.current = false;
        await studioProjectClose({ project_id: payload.projectId, client_id: clientId }).catch(() => {});
      }
      await studioPopoutReturn();
    } catch {
      returningRef.current = false;
      showErrorToast("Preview couldn't return to the workspace. Try again.", {
        uniqueID: 'player:return',
        action: { label: 'Try again', onClick: () => closeAndReturn() },
      });
    }
  }, [clientId, payload.projectId]);

  useEffect(() => {
    let alive = true;
    const stops: Array<() => void> = [];
    const keep = (fn: () => void) => (alive ? void stops.push(fn) : fn());

    void on('studio://sync', (ev) => {
      if (!alive || ev.projectId !== payload.projectId) return;
      try { Y.applyUpdate(project.doc, decode(ev.update)); } catch {}
    }).then(keep, () => {});

    if (windowed) {
      void on('studio://popout-close-requested', () => {
        if (alive) void closeAndReturn();
      }).then(keep, () => {});
    }

    void studioProjectOpen({
      thread_id: payload.threadId,
      slug: payload.slug,
      client_id: clientId,
      editor_project_id: payload.projectId,
      ...(payload.draft ? { draft: true } : {}),
    }).then((res) => {
      if (!alive) {
        void studioProjectClose({ project_id: payload.projectId, client_id: clientId }).catch(() => {});
        return;
      }
      openedRef.current = true;
      Y.applyUpdate(project.doc, decode(res.update));
      setReady(true);
    }).catch(() => {
      if (alive) setError('Preview could not be loaded.');
    });

    return () => {
      alive = false;
      stops.forEach((fn) => fn());
      if (openedRef.current) {
        openedRef.current = false;
        void studioProjectClose({ project_id: payload.projectId, client_id: clientId }).catch(() => {});
      }
      project.doc.destroy();
    };
  }, [clientId, closeAndReturn, payload.draft, payload.projectId, payload.slug, payload.threadId, project, windowed]);

  return { clientId, project, ready, error, closeAndReturn };
}
