import { useEffect, useRef, type RefObject } from 'react';
import { hitTestCanvasDropPane, registerCanvasDropPane } from '../../../../platform/tauri/drop-zones.js';
import { on } from '../../../../platform/tauri/events.js';

interface Options {
  pane: RefObject<HTMLElement | null>;
  canEdit: () => boolean;
  /** Finder files released over the pane; the point is where, so the timeline can aim them at a track. */
  onDrop: (dropToken: string, clientX: number, clientY: number) => void;
  /** Where a Finder drag is while it is over the pane, over the track area or not; null once it leaves. */
  onDrag: (hover: { clientX: number; clientY: number; overTracks: boolean } | null) => void;
}

function overTrackArea(pane: HTMLElement | null, x: number, y: number): boolean {
  const zone = pane?.querySelector<HTMLElement>('[data-timeline-drop-zone="true"]');
  if (!zone) return false;
  const rect = zone.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

/** Finder drops (`studio://drop`) on the editor pane. Every file lands on the timeline, never on a canvas. */
export function useEditorFileDrop(options: Options): void {
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    const element = options.pane.current;
    if (!element) return;
    return registerCanvasDropPane(element);
  }, [options.pane]);

  useEffect(() => {
    let live = true;
    let stopDrop: (() => void) | undefined;
    let stopDrag: (() => void) | undefined;
    const clear = () => latest.current.onDrag(null);

    void on('studio://drop', (event) => {
      const { pane, canEdit, onDrop } = latest.current;
      clear();
      if (!live || !canEdit() || !hitTestCanvasDropPane(pane.current, event.x, event.y)) return;
      onDrop(event.dropToken, event.x, event.y);
    }).then((unlisten) => (live ? (stopDrop = unlisten) : unlisten()), () => {});

    void on('studio://drag', (event) => {
      if (!live) return;
      const { pane, canEdit, onDrag } = latest.current;
      if (event.kind === 'leave' || !canEdit() || !hitTestCanvasDropPane(pane.current, event.x, event.y)) {
        clear();
        return;
      }
      onDrag({ clientX: event.x, clientY: event.y, overTracks: overTrackArea(pane.current, event.x, event.y) });
    }).then((unlisten) => (live ? (stopDrag = unlisten) : unlisten()), () => {});

    const ownerWin = options.pane.current?.ownerDocument?.defaultView ?? null;
    ownerWin?.addEventListener('blur', clear);
    return () => {
      live = false;
      ownerWin?.removeEventListener('blur', clear);
      clear();
      stopDrop?.();
      stopDrag?.();
    };
  }, [options.pane]);
}
