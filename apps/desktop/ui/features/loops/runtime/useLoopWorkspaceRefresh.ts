import { useCallback, useEffect, useRef, useState } from 'react';
import type { Workspace } from '../../../entities/workspace/model/workspace.js';
import { on } from '../../../platform/tauri/events.js';
import { loadWorkspace } from '../../../platform/tauri/projects/workspace.js';

interface ReadSession {
  userId: string;
  active: boolean;
  reading: boolean;
  dirty: boolean;
}

/** Native reads carry content; Loop events only invalidate it. One trailing read repairs a burst. */
export function useLoopWorkspaceRefresh({userId, onSnapshot, onError}: {
  userId: string | null;
  onSnapshot: (snapshot: Workspace) => void;
  onError?: () => void;
}): { refresh: () => void; loaded: boolean } {
  const [loadedOwner, setLoadedOwner] = useState<string | null>(null);
  const owner = useRef(userId);
  owner.current = userId;
  const callbacks = useRef({onSnapshot, onError});
  callbacks.current = {onSnapshot, onError};
  const current = useRef<ReadSession | null>(null);
  const refresh = useCallback(() => {
    const session = current.current;
    const owned = (): boolean => Boolean(session?.active && current.current === session && owner.current === session.userId);
    if (!session || !owned()) return;
    session.dirty = true;
    if (session.reading) return;
    session.reading = true;
    void (async () => {
      try {
        while (owned() && session.dirty) {
          session.dirty = false;
          try {
            const snapshot = await loadWorkspace();
            if (owned()) {
              callbacks.current.onSnapshot(snapshot);
              setLoadedOwner(session.userId);
            }
          } catch {
            if (owned()) callbacks.current.onError?.();
          }
        }
      } finally {session.reading = false;}
    })();
  }, []);

  useEffect(() => {
    setLoadedOwner(null);
    callbacks.current.onSnapshot({version: 1, repositories: [], threads: []});
    if (!userId) {current.current = null; return;}
    const session: ReadSession = {userId, active: true, reading: false, dirty: false};
    current.current = session;
    const invalidate = (): void => {
      if (session.active && current.current === session && owner.current === userId) refresh();
    };
    const listeners = [on('exec://loops-changed', invalidate), on('exec://loop-run-changed', invalidate)];
    refresh();
    return () => {
      session.active = false;
      session.dirty = false;
      if (current.current === session) current.current = null;
      for (const listener of listeners) void listener.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [refresh, userId]);
  return { refresh, loaded: userId !== null && loadedOwner === userId };
}
