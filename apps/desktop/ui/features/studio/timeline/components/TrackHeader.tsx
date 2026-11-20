import {
  Captions,
  Film,
  Layers,
  Lock,
  Mic,
  Music,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { Track, TrackKind } from 'exec-video/model';
import { HEADER_COLUMN_WIDTH } from '../model/timeline-state.js';

export interface TrackHeaderProps {
  readonly track: Track;
}

function TrackIcon({ kind }: { readonly kind: TrackKind }) {
  switch (kind) {
    case 'video':
      return <Film size={13} className="shrink-0 text-muted-foreground" />;
    case 'overlay':
      return <Layers size={13} className="shrink-0 text-muted-foreground" />;
    case 'motion':
      return <Sparkles size={13} className="shrink-0 text-muted-foreground" />;
    case 'music':
      return <Music size={13} className="shrink-0 text-muted-foreground" />;
    case 'voice':
      return <Mic size={13} className="shrink-0 text-muted-foreground" />;
    case 'sfx':
      return <Volume2 size={13} className="shrink-0 text-muted-foreground" />;
    case 'caption':
      return <Captions size={13} className="shrink-0 text-muted-foreground" />;
  }
}

export function TrackHeader({ track }: TrackHeaderProps) {
  return (
    <div
      style={{ width: `${HEADER_COLUMN_WIDTH}px` }}
      className="flex h-full shrink-0 items-center justify-between gap-1.5 border-r border-border bg-canvas-panel px-2.5 type-caption text-foreground select-none"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <TrackIcon kind={track.kind} />
        <span className="truncate">{track.name}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1 text-muted-foreground">
        {track.muted && <VolumeX size={12} aria-label="Track muted" />}
        {track.locked && <Lock size={12} aria-label="Track locked" />}
      </div>
    </div>
  );
}
