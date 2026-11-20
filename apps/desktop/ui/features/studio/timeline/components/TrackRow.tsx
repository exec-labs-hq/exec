import type { Clip, Fps, Track } from 'exec-video/model';
import { TRACK_ROW_HEIGHT, VIDEO_TRACK_ROW_HEIGHT } from '../model/timeline-state.js';
import { ClipView } from './ClipView.js';
import { TrackHeader } from './TrackHeader.js';

export interface TrackRowProps {
  readonly track: Track;
  readonly clips: readonly Clip[];
  readonly fps: Fps;
  readonly pxPerFrame: number;
  readonly contentWidthPx: number;
  readonly selectedClipId: string | null;
  readonly onSelectClip: (clipId: string) => void;
}

export function TrackRow({
  track,
  clips,
  fps,
  pxPerFrame,
  contentWidthPx,
  selectedClipId,
  onSelectClip,
}: TrackRowProps) {
  const rowHeight = track.kind === 'video' ? VIDEO_TRACK_ROW_HEIGHT : TRACK_ROW_HEIGHT;

  return (
    <div
      style={{ height: `${rowHeight}px` }}
      className="flex min-w-full items-stretch border-b border-border bg-canvas-floor"
      role="row"
      aria-label={track.name}
    >
      <div className="sticky left-0 z-10">
        <TrackHeader track={track} />
      </div>
      <div
        style={{ width: `${contentWidthPx}px` }}
        className="relative h-full shrink-0"
      >
        {clips.map((clip) => (
          <ClipView
            key={clip.id}
            clip={clip}
            fps={fps}
            pxPerFrame={pxPerFrame}
            selected={selectedClipId === clip.id}
            onSelect={onSelectClip}
          />
        ))}
      </div>
    </div>
  );
}
