import { useEffect, useMemo, useRef, useState } from 'react';

import {
  EMPTY_TASK_MARKERS,
  type TaskMarker,
  type TranscriptTask,
} from '../model/task-markers.js';

interface TaskMarkersOptions {
  conversationId: string;
  currentTask: TranscriptTask | null;
  lastEntryKey: string | null;
}

interface TaskMarkers {
  leadingMarkers: TaskMarker[];
  markersAfterEntry: Map<string, TaskMarker[]>;
}

/** Captures one immutable visual delimiter for each task observed in a conversation. */
export function useTaskMarkers({
  conversationId,
  currentTask,
  lastEntryKey,
}: TaskMarkersOptions): TaskMarkers {
  const [markerState, setMarkerState] = useState<{
    conversationId: string;
    markers: TaskMarker[];
  }>(() => ({ conversationId, markers: [] }));
  const lastEntryKeyRef = useRef(lastEntryKey);
  lastEntryKeyRef.current = lastEntryKey;
  const currentTaskId = currentTask?.execTaskId ?? null;
  const currentTaskTitle = currentTask?.title ?? null;

  useEffect(() => {
    if (!currentTaskId) return;
    setMarkerState((current) => {
      const base = current.conversationId === conversationId ? current.markers : [];
      if (base.some((marker) => marker.execTaskId === currentTaskId)) {
        return current.conversationId === conversationId
          ? current
          : { conversationId, markers: base };
      }
      return {
        conversationId,
        markers: [...base, {
          execTaskId: currentTaskId,
          title: currentTaskTitle ?? currentTaskId,
          afterEntryKey: lastEntryKeyRef.current,
        }],
      };
    });
  }, [conversationId, currentTaskId, currentTaskTitle]);

  const taskMarkers = markerState.conversationId === conversationId
    ? markerState.markers
    : EMPTY_TASK_MARKERS;
  const markersAfterEntry = useMemo(() => {
    const byKey = new Map<string, TaskMarker[]>();
    for (const marker of taskMarkers) {
      if (marker.afterEntryKey === null) continue;
      const bucket = byKey.get(marker.afterEntryKey) ?? [];
      bucket.push(marker);
      byKey.set(marker.afterEntryKey, bucket);
    }
    return byKey;
  }, [taskMarkers]);
  const leadingMarkers = useMemo(
    () => taskMarkers.filter((marker) => marker.afterEntryKey === null),
    [taskMarkers],
  );
  return { leadingMarkers, markersAfterEntry };
}
