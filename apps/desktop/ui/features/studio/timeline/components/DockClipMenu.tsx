import type { Timeline } from 'exec-video/model';
import { supportsClipRange } from '../model/clip-range.js';
import type { useClipRange } from '../runtime/useClipRange.js';
import type { useDockActions } from '../runtime/useDockActions.js';
import type { useTimelineEdit } from '../runtime/useTimelineEdit.js';
import { ClipContextMenu } from './ClipContextMenu.js';
import type { ClipMenuTarget } from './ClipView.js';

interface Props {
  readonly target: ClipMenuTarget & { clipId: string };
  readonly timeline: Timeline;
  readonly playheadFrame: number;
  readonly ripple: boolean;
  readonly rangeAvailable: boolean;
  readonly canEditTimeline: boolean;
  readonly editorMediaAccess?: 'read' | 'write' | undefined;
  readonly poppedOut: boolean;
  readonly clipRange: ReturnType<typeof useClipRange>;
  readonly actions: ReturnType<typeof useDockActions>;
  readonly edit: ReturnType<typeof useTimelineEdit>;
  readonly onSplit: () => void;
  readonly onDelete: () => void;
  readonly onDeleted: () => void;
  readonly onRevealNode?: ((id: string) => void) | undefined;
  readonly onClose: () => void;
}

/** The right-click menu of one clip: what it offers depends on the range tool, track lock and access. */
export function DockClipMenu({ target, timeline, playheadFrame, ripple, rangeAvailable, canEditTimeline, editorMediaAccess, poppedOut, clipRange, actions, edit, onSplit, onDelete, onDeleted, onRevealNode, onClose }: Props) {
  const clip = timeline.clips.find((item) => item.id === target.clipId);
  if (!clip) return null;
  const fps = timeline.settings.fps;
  const frame = target.frame ?? playheadFrame;
  const locked = Boolean(timeline.tracks.find((track) => track.id === clip.track)?.locked);
  const hasRange = clipRange.range?.clipId === clip.id;
  return (
    <ClipContextMenu clip={clip} x={target.x} y={target.y} anchor={target.anchor} locked={locked}
      onSelectRange={rangeAvailable && !clipRange.active && !locked && supportsClipRange(clip) ? clipRange.toggle : undefined}
      range={clipRange.active && supportsClipRange(clip) ? {
        onSplit: hasRange && clipRange.canSplit ? onSplit : undefined,
        onDelete: hasRange && clipRange.ready ? onDelete : undefined,
        onExit: clipRange.toggle,
      } : undefined}
      cut={!clipRange.active && editorMediaAccess !== 'read' ? { frame, fps, atPointer: target.frame !== undefined,
        onCut: (action) => { void edit.cutClipAtFrame(clip.id, frame, action); } } : undefined}
      onRetryAudio={canEditTimeline ? actions.handleRetryAudioClip : undefined} onCaptions={actions.handleTranscribeClip}
      onOpenScene={editorMediaAccess && !poppedOut ? actions.openScene : undefined}
      onDuplicate={clipRange.active ? undefined : () => { void edit.duplicateSelected(); }}
      onDelete={clipRange.active ? undefined : () => { void edit.deleteSelected(ripple); onDeleted(); }}
      onRevealNode={onRevealNode} onClose={onClose} />
  );
}
