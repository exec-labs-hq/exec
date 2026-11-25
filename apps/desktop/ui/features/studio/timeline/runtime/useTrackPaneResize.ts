import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { clampDockHeight, recallTimelineState, rememberTimelineState } from '../model/timeline-state.js';
import { attachOwnerPointerDrag } from './pointer-drag.js';

/** The height the editor gives the tracks until the person drags the divider. */
export const DEFAULT_TRACK_PANE_HEIGHT = 256;

/**
 * The height of the tracks under the preview in the editor. A divider above them drags it taller or shorter, up
 * to the share of the editor that still leaves the preview room; it is remembered with the project's timeline.
 */
export function useTrackPaneResize(projectId: string, dock: RefObject<HTMLElement | null>) {
  const [height, setHeight] = useState(() => recallTimelineState(projectId)?.dockHeight ?? DEFAULT_TRACK_PANE_HEIGHT);
  const stopRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { stopRef.current?.(); }, []);

  const onResizeDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    stopRef.current?.();
    const startY = event.clientY;
    const startHeight = height;
    let latest = height;
    stopRef.current = attachOwnerPointerDrag(event.currentTarget.ownerDocument, {
      onMove: (ev) => {
        latest = clampDockHeight(startHeight + (startY - ev.clientY), dock.current?.clientHeight);
        setHeight(latest);
      },
      onEnd: () => {
        stopRef.current = null;
        rememberTimelineState(projectId, { dockHeight: latest });
      },
    });
  }, [dock, height, projectId]);

  return { height: clampDockHeight(height, dock.current?.clientHeight), onResizeDown };
}
