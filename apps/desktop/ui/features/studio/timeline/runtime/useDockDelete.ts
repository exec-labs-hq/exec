import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { Clip, Track } from 'exec-video/model';
import type { useClipRange } from './useClipRange.js';
import type { useTimelineEdit } from './useTimelineEdit.js';

interface Args {
  readonly tracks: readonly Track[];
  readonly clipsByTrack: ReadonlyMap<string, readonly Clip[]>;
  readonly trackSelection: string | null;
  readonly canEditTimeline: boolean;
  readonly editorMediaAccess?: 'read' | 'write' | undefined;
  readonly ripple: boolean;
  readonly clipRange: ReturnType<typeof useClipRange>;
  readonly edit: ReturnType<typeof useTimelineEdit>;
  readonly dockRef: RefObject<HTMLElement | null>;
  readonly setSelection: (next: Set<string>) => void;
  readonly setSelectedTrackId: Dispatch<SetStateAction<string | null>>;
}

/**
 * Delete for the toolbar and keyboard: a marked range, the selected empty track, or the selected clips.
 * `withRipple` is an explicit modifier (Shift+Delete) and never a pointer event.
 */
export function useDockDelete({ tracks, clipsByTrack, trackSelection, canEditTimeline, editorMediaAccess, ripple, clipRange, edit, dockRef, setSelection, setSelectedTrackId }: Args) {
  const selectedTrack = tracks.find(({ id }) => id === trackSelection);
  const selectedTrackId = selectedTrack?.id ?? null;
  const canDeleteTrack = canEditTimeline && Boolean(selectedTrack && !selectedTrack.locked && !clipsByTrack.get(selectedTrack.id)?.length);
  const { removeTrack: removeTimelineTrack } = edit;
  const removeTrack = useCallback((id: string) => {
    void removeTimelineTrack(id);
    setSelectedTrackId((current) => current === id ? null : current);
    dockRef.current?.focus();
  }, [removeTimelineTrack, setSelectedTrackId, dockRef]);
  const deleteSelection = (withRipple = ripple) => {
    if (editorMediaAccess === 'read') return;
    if (clipRange.active) {
      if (clipRange.ready) {
        void clipRange.apply('remove', withRipple || ripple);
        setSelection(new Set());
      }
      return;
    }
    if (selectedTrackId !== null) {
      if (canDeleteTrack) removeTrack(selectedTrackId);
    } else {
      void edit.deleteSelected(withRipple);
      setSelection(new Set());
    }
  };
  return { selectedTrackId, canDeleteTrack, removeTrack, deleteSelection };
}
