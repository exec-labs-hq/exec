import type { Clip, Fps } from 'exec-video/model';
import { formatRulerLabel } from '../model/time-format.js';
import { frameToPx } from '../model/zoom.js';

export interface ClipViewProps {
  readonly clip: Clip;
  readonly fps: Fps;
  readonly pxPerFrame: number;
  readonly selected: boolean;
  readonly onSelect: (clipId: string) => void;
}

function defaultClipLabel(clip: Clip): string {
  if (clip.name && clip.name.trim().length > 0) return clip.name;
  if (clip.type === 'media') {
    if (clip.mediaKind === 'video') return 'Video clip';
    if (clip.mediaKind === 'image') return 'Image still';
    return 'Audio clip';
  }
  if (clip.type === 'motion') return clip.blockId ?? 'Motion graphic';
  return 'Captions';
}

export function ClipView({ clip, fps, pxPerFrame, selected, onSelect }: ClipViewProps) {
  const left = frameToPx(clip.start, pxPerFrame);
  const width = Math.max(6, frameToPx(clip.dur, pxPerFrame));
  const label = defaultClipLabel(clip);
  const startLabel = formatRulerLabel(clip.start, fps);
  const durSeconds = Math.max(0.1, Math.round((clip.dur / fps) * 10) / 10);

  const toneClass = clip.failed
    ? 'border-destructive bg-destructive/15 text-destructive'
    : clip.pending
      ? 'border-dashed border-border-strong bg-muted text-muted-foreground'
      : 'border-border-strong bg-control text-foreground';
  const selectionClass = selected ? 'ring-1 ring-primary border-primary' : '';

  return (
    <button
      type="button"
      data-clip-id={clip.id}
      aria-label={`${label}, ${durSeconds} seconds, starts at ${startLabel}`}
      aria-pressed={selected}
      onClick={(event) => {
        event.stopPropagation();
        onSelect(clip.id);
      }}
      style={{ left: `${left}px`, width: `${width}px` }}
      className={`absolute top-1 bottom-1 flex min-w-0 items-center overflow-hidden rounded-sm border px-1.5 text-left type-caption transition-colors hover:bg-accent focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none ${toneClass} ${selectionClass}`}
    >
      <span className="truncate font-medium">{label}</span>
    </button>
  );
}
