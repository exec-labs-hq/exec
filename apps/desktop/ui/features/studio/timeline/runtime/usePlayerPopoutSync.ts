import { useCallback, useEffect, useRef, useState } from 'react';
import { showErrorToast } from '../../../../components/toast.js';
import { on } from '../../../../platform/tauri/events.js';
import type { CanvasPreviewPort } from '../../model/contracts.js';
import {
  studioPlayheadBroadcast,
  studioPopoutEmitPlayhead,
  studioPopoutOpen,
  studioPopoutRequestReturn,
} from '../../../../platform/tauri/studio/popout.js';
import {
  encodePlayerPopoutPayload,
  playerPopoutTabId,
  playerPopoutWindowLabel,
} from '../../runtime/popout-payload.js';

export interface PlayerPopoutContext {
  readonly accountKey: string;
  readonly threadId: string;
  readonly slug: string;
  readonly title: string;
  readonly draft?: boolean;
}

/**
 * The editor's side of every other player: the pop-out window and the canvas's preview tab, which may
 * itself sit in a window. A viewer in a window takes the dock's own player away (`poppedOut`); a preview
 * tab in the workspace only follows along, and any viewer that opens mid-cut is told where the playhead is.
 */
export function useConsolePlayerPopout(args: {
  readonly projectId: string;
  readonly popoutContext?: PlayerPopoutContext | undefined;
  readonly preview?: CanvasPreviewPort | undefined;
  readonly frame: number;
  readonly playing: boolean;
  readonly muted: boolean;
  readonly onRemoteSync?: (frame: number, playing: boolean) => void;
  readonly onRemoteSeek?: (frame: number) => void;
  readonly onRemotePlaying?: (playing: boolean) => void;
}) {
  const [poppedOut, setPoppedOut] = useState(false);
  const poppedOutRef = useRef(false);
  const latest = useRef(args);
  latest.current = args;
  const tabId = playerPopoutTabId(args.projectId);
  const targetLabel = playerPopoutWindowLabel(args.projectId);

  const emitToPopout = useCallback((frame: number, playing: boolean, muted?: boolean) => {
    const event = {
      projectId: latest.current.projectId, frame, playing, ...(muted !== undefined ? { muted } : {}), source: 'console' as const,
    };
    // A preview tab can be in any window, so it is told by broadcast; the pop-out is addressed directly.
    if (latest.current.preview?.open) void studioPlayheadBroadcast(event).catch(() => {});
    else if (poppedOutRef.current) void studioPopoutEmitPlayhead(targetLabel, event).catch(() => {});
  }, [targetLabel]);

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
      if (ev.request) {
        emitToPopout(latest.current.frame, latest.current.playing, latest.current.muted);
        return;
      }
      if (latest.current.onRemoteSync) latest.current.onRemoteSync(ev.frame, ev.playing);
      else { latest.current.onRemoteSeek?.(ev.frame); latest.current.onRemotePlaying?.(ev.playing); }
    }).then(keep, () => {});
    return () => {
      alive = false;
      stops.forEach((fn) => fn());
      if (poppedOutRef.current) {
        poppedOutRef.current = false;
        void studioPopoutRequestReturn(tabId).catch(() => {});
      }
    };
  }, [tabId, emitToPopout]);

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
      showErrorToast("Couldn't open preview window. Try again.", 'player:popout');
    }
  }, [tabId, targetLabel]);

  const returnPlayer = useCallback(async () => {
    if (!poppedOutRef.current && latest.current.preview) {
      if (latest.current.preview.windowKey) latest.current.preview.onReturn();
      else if (latest.current.preview.open) latest.current.preview.onOpen();
      return;
    }
    poppedOutRef.current = false;
    await studioPopoutRequestReturn(tabId).catch(() => {
      showErrorToast("Preview couldn't return to the workspace. Try again.", 'player:return');
    });
  }, [tabId]);

  const previewOpen = Boolean(args.preview?.open);
  const previewWindowed = Boolean(args.preview?.windowKey);
  const externalWindow = poppedOut || previewWindowed;
  return {
    poppedOut: externalWindow || previewOpen,
    inPreviewTab: previewOpen && !externalWindow,
    canPopOut: Boolean(args.popoutContext) || previewWindowed,
    popOutPlayer, returnPlayer, emitToPopout,
  };
}
