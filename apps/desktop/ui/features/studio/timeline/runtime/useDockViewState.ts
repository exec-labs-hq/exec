import { useCallback, useEffect, useState } from 'react';
import { recallTimelineState, rememberTimelineState, type TimelineUiMode } from '../model/timeline-state.js';
import { DEFAULT_PX_PER_FRAME } from '../model/zoom.js';

export interface SceneLocation { readonly projectId: string; readonly clipId: string; readonly frame: number }

interface Args {
  readonly projectId: string;
  readonly controlledMode: TimelineUiMode | undefined;
  readonly modeLocked: boolean;
  readonly onModeChange?: ((mode: TimelineUiMode) => void) | undefined;
}

/** The dock's remembered view (mode, zoom, scroll, snap, ripple, open scene), restored whenever the project changes. */
export function useDockViewState({ projectId, controlledMode, modeLocked, onModeChange }: Args) {
  const saved = recallTimelineState(projectId);
  const [localMode, setLocalMode] = useState<TimelineUiMode>(() => saved?.mode ?? 'dock');
  const [pxPerFrame, setPxPerFrame] = useState(() => saved?.pxPerFrame ?? DEFAULT_PX_PER_FRAME);
  const [scrollX, setScrollX] = useState(() => saved?.scrollX ?? 0);
  const [snap, setSnap] = useState(() => saved?.snap ?? true);
  const [ripple, setRipple] = useState(() => saved?.ripple ?? false);
  const [sceneLocation, setSceneLocation] = useState<SceneLocation | null>(
    () => (saved?.sceneClipId ? { projectId, clipId: saved.sceneClipId, frame: saved.sceneFrame } : null),
  );
  const effectiveMode: TimelineUiMode = controlledMode ?? localMode;
  const setMode = useCallback((next: TimelineUiMode) => {
    if (modeLocked) return;
    rememberTimelineState(projectId, { mode: next }); setLocalMode(next); onModeChange?.(next);
  }, [modeLocked, onModeChange, projectId]);
  useEffect(() => {
    const nextSaved = recallTimelineState(projectId);
    if (controlledMode === undefined) setLocalMode(nextSaved?.mode ?? 'dock');
    setPxPerFrame(nextSaved?.pxPerFrame ?? DEFAULT_PX_PER_FRAME);
    setScrollX(nextSaved?.scrollX ?? 0);
    setSnap(nextSaved?.snap ?? true);
    setRipple(nextSaved?.ripple ?? false);
    setSceneLocation(nextSaved?.sceneClipId ? { projectId, clipId: nextSaved.sceneClipId, frame: nextSaved.sceneFrame } : null);
  }, [controlledMode, projectId]);
  return { saved, effectiveMode, setMode, pxPerFrame, setPxPerFrame, scrollX, setScrollX, snap, setSnap, ripple, setRipple, sceneLocation, setSceneLocation };
}
