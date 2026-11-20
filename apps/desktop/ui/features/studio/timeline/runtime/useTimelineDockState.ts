import { useCallback, useEffect, useState } from 'react';
import type { ProjectDoc } from '@exec-studio/sync';
import { projectHasTimelineOrMedia } from '../model/timeline-selectors.js';
import {
  DEFAULT_DOCK_HEIGHT,
  clampDockHeight,
  recallTimelineState,
  rememberTimelineState,
} from '../model/timeline-state.js';

export interface TimelineDockState {
  readonly eligible: boolean;
  readonly open: boolean;
  readonly dockHeight: number;
  readonly setOpen: (next: boolean) => void;
  readonly toggleOpen: () => void;
  readonly setDockHeight: (next: number, containerHeight?: number) => void;
}

export function useTimelineDockState(
  projectId: string,
  project: ProjectDoc | null,
): TimelineDockState {
  const [eligible, setEligible] = useState(() => projectHasTimelineOrMedia(project));
  const [, setRevision] = useState(0);

  useEffect(() => {
    setEligible(projectHasTimelineOrMedia(project));
    if (!project?.doc || typeof project.doc.on !== 'function') return;
    const onUpdate = () => {
      const next = projectHasTimelineOrMedia(project);
      setEligible((prev) => (prev === next ? prev : next));
    };
    project.doc.on('update', onUpdate);
    return () => {
      project.doc.off('update', onUpdate);
    };
  }, [project]);

  const saved = recallTimelineState(projectId);
  const open = eligible && (saved?.open ?? false);
  const dockHeight = saved?.dockHeight ?? DEFAULT_DOCK_HEIGHT;

  const setOpen = useCallback(
    (next: boolean) => {
      if (!projectId) return;
      rememberTimelineState(projectId, { open: next });
      setRevision((v) => v + 1);
    },
    [projectId],
  );

  const toggleOpen = useCallback(() => {
    const cur = recallTimelineState(projectId)?.open ?? false;
    setOpen(!cur);
  }, [projectId, setOpen]);

  const setDockHeight = useCallback(
    (next: number, containerHeight?: number) => {
      if (!projectId) return;
      rememberTimelineState(projectId, { dockHeight: clampDockHeight(next, containerHeight) });
      setRevision((v) => v + 1);
    },
    [projectId],
  );

  return { eligible, open, dockHeight, setOpen, toggleOpen, setDockHeight };
}
