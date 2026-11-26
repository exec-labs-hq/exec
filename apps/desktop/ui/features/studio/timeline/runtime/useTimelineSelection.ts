import { useCallback, useState } from 'react';
import type { Timeline } from 'exec-video/model';

/** Which clips or which one track the person has selected; a clip selection and a track selection never coexist. */
export function useTimelineSelection(clips: Timeline['clips'], initial?: ReadonlySet<string>) {
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => initial ?? new Set());
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);

  const selectClip = useCallback((clipId: string, additive: boolean) => {
    setSelectedTrackId(null);
    setSelection((prev) => {
      if (!additive) return prev.size === 1 && prev.has(clipId) ? prev : new Set([clipId]);
      const next = new Set(prev);
      if (next.has(clipId)) next.delete(clipId); else next.add(clipId);
      return next;
    });
  }, []);

  const navigateClip = useCallback((dir: -1 | 1) => {
    const ordered = [...clips].sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
    if (!ordered.length) return;
    const current = [...selection][0];
    const curIdx = current ? ordered.findIndex((c) => c.id === current) : -1;
    setSelection(new Set([ordered[curIdx < 0 ? 0 : Math.max(0, Math.min(ordered.length - 1, curIdx + dir))]!.id]));
  }, [clips, selection]);

  return { selection, setSelection, selectedTrackId, setSelectedTrackId, selectClip, navigateClip };
}
