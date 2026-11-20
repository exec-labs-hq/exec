import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import { projectDocFrom, type ProjectDoc } from '@exec-studio/sync';
import { on } from '../../../../platform/tauri/events.js';
import {
  studioPopoutEmitPlayhead,
  studioPopoutOpen,
  studioPopoutRequestReturn,
  studioPopoutReturn,
} from '../../../../platform/tauri/studio/popout.js';
import { studioProjectClose, studioProjectOpen } from '../../../../platform/tauri/studio/projects.js';
import {
  encodePlayerPopoutPayload,
  playerPopoutTabId,
  playerPopoutWindowLabel,
  type PlayerPopoutPayload,
} from '../../runtime/popout-payload.js';
import { decode } from '../../runtime/project-bytes.js';

export interface PlayerPopoutContext {
  readonly accountKey: string;
  readonly threadId: string;
  readonly slug: string;
  readonly title: string;
  readonly draft?: boolean;
}

export function useConsolePlayerPopout(args: {
  readonly projectId: string;
  readonly popoutContext?: PlayerPopoutContext | undefined;
  readonly frame: number;
  readonly playing: boolean;
  readonly muted: boolean;
  readonly onRemoteSeek: (frame: number) => void;
  readonly onRemotePlaying: (playing: boolean) => void;
}) {
  const [poppedOut, setPoppedOut] = useState(false);
  const poppedOutRef = useRef(false);
  const latest = useRef(args);
  latest.current = args;
  const tabId = playerPopoutTabId(args.projectId);
  const targetLabel = playerPopoutWindowLabel(args.projectId);

  useEffect(() => {
    let alive = true;
    const stops: Array<() => void> = [];
    const keep = (fn: () => void) => (alive ? void stops.push(fn) : fn());
    void on('studio://popout-returned', (ev) => {
      if (alive && ev.tabId === tabId) {
        poppedOutRef.current = false;
        setPoppedOut(false);
      }
    }).then(keep, () => {});
    void on('studio://player-playhead', (ev) => {
      if (!alive || ev.projectId !== latest.current.projectId || ev.source !== 'popout') return;
      latest.current.onRemoteSeek(ev.frame);
      latest.current.onRemotePlaying(ev.playing);
    }).then(keep, () => {});
    return () => {
      alive = false;
      stops.forEach((fn) => fn());
      if (poppedOutRef.current) {
        poppedOutRef.current = false;
        void studioPopoutRequestReturn(tabId).catch(() => {});
      }
    };
  }, [tabId]);

  const emitToPopout = useCallback((frame: number, playing: boolean, muted?: boolean) => {
    if (!poppedOutRef.current) return;
    void studioPopoutEmitPlayhead(targetLabel, {
      projectId: latest.current.projectId, frame, playing, ...(muted !== undefined ? { muted } : {}), source: 'console',
    }).catch(() => {});
  }, [targetLabel]);

  const popOutPlayer = useCallback(async () => {
    const ctx = latest.current.popoutContext;
    if (!ctx || poppedOutRef.current) return;
    poppedOutRef.current = true;
    setPoppedOut(true);
    try {
      await studioPopoutOpen(tabId, encodePlayerPopoutPayload({
        projectId: latest.current.projectId, view: 'player', accountKey: ctx.accountKey,
        threadId: ctx.threadId, slug: ctx.slug, title: ctx.title, ...(ctx.draft ? { draft: true } : {}),
      }));
      void studioPopoutEmitPlayhead(targetLabel, {
        projectId: latest.current.projectId, frame: latest.current.frame, playing: latest.current.playing,
        muted: latest.current.muted, source: 'console',
      }).catch(() => {});
    } catch {
      poppedOutRef.current = false;
      setPoppedOut(false);
    }
  }, [tabId, targetLabel]);

  const returnPlayer = useCallback(async () => {
    poppedOutRef.current = false;
    await studioPopoutRequestReturn(tabId).catch(() => {});
  }, [tabId]);

  return { poppedOut, canPopOut: Boolean(args.popoutContext), popOutPlayer, returnPlayer, emitToPopout };
}

export function useReadOnlyTimelineReplica(payload: PlayerPopoutPayload) {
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

    void on('studio://popout-close-requested', () => {
      if (alive) void closeAndReturn();
    }).then(keep, () => {});

    void studioProjectOpen({
      thread_id: payload.threadId,
      slug: payload.slug,
      client_id: clientId,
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
  }, [clientId, closeAndReturn, payload.draft, payload.projectId, payload.slug, payload.threadId, project]);

  return { clientId, project, ready, error, closeAndReturn };
}
