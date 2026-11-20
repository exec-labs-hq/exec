import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { AlertCircle } from 'lucide-react';
import type { Clip, Fps } from 'exec-video/model';
import { MIN_CLIP_WIDTH_PX, TRIM_HANDLE_WIDTH } from '../model/layout.js';
import { formatRulerLabel } from '../model/time-format.js';
import { frameToPx } from '../model/zoom.js';
import type { CanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import { ClipCanvas } from './ClipCanvas.js';

export interface ClipViewProps {
  readonly projectId: string;
  readonly clip: Clip;
  readonly displayStart: number;
  readonly displayDur: number;
  readonly fps: Fps;
  readonly pxPerFrame: number;
  readonly rowHeightPx: number;
  readonly scrollX: number;
  readonly viewportWidthPx: number;
  readonly derivedRevision: number;
  readonly drawScheduler: CanvasDrawScheduler;
  readonly selected: boolean;
  readonly locked: boolean;
  readonly onSelect: (clipId: string, additive: boolean) => void;
  readonly onMoveStart?: (clip: Clip, event: ReactPointerEvent<HTMLElement>) => void;
  readonly onTrimStart?: (clip: Clip, edge: 'start' | 'end', event: ReactPointerEvent<HTMLElement>) => void;
  readonly onContextMenu?: ((clip: Clip, x: number, y: number) => void) | undefined;
}

export function defaultClipLabel(clip: Clip): string {
  if (clip.name && clip.name.trim().length > 0) return clip.name;
  if (clip.type === 'media') {
    if (clip.mediaKind === 'video') return 'Video clip';
    if (clip.mediaKind === 'image') return 'Image still';
    return 'Audio clip';
  }
  if (clip.type === 'motion') return clip.blockId ?? 'Motion graphic';
  return 'Captions';
}

export function ClipView({
  projectId,
  clip,
  displayStart,
  displayDur,
  fps,
  pxPerFrame,
  rowHeightPx,
  scrollX,
  viewportWidthPx,
  derivedRevision,
  drawScheduler,
  selected,
  locked,
  onSelect,
  onMoveStart,
  onTrimStart,
  onContextMenu,
}: ClipViewProps) {
  const left = frameToPx(displayStart, pxPerFrame);
  const width = Math.max(MIN_CLIP_WIDTH_PX, frameToPx(displayDur, pxPerFrame));
  const label = defaultClipLabel(clip);
  const startLabel = formatRulerLabel(displayStart, fps);
  const durSeconds = Math.max(0.1, Math.round((displayDur / fps) * 10) / 10);
  const statusSuffix = clip.failed ? ', failed' : clip.pending ? ', generating' : '';

  const toneClass = clip.failed
    ? 'border-destructive bg-destructive/15 text-destructive'
    : clip.pending
      ? 'border-dashed border-border-strong bg-muted text-muted-foreground'
      : selected
        ? 'border-primary bg-accent text-foreground'
        : 'border-border-strong bg-control text-foreground';
  const selectionClass = selected ? 'ring-1 ring-primary z-10' : '';
  const transitionFrames = clip.type === 'media' && clip.transition ? clip.transition.frames : 0;
  const transitionWidth = transitionFrames > 0 ? Math.min(width, frameToPx(transitionFrames, pxPerFrame)) : 0;

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    onSelect(clip.id, event.shiftKey || event.metaKey || event.ctrlKey);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    if (!selected && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
      onSelect(clip.id, false);
    }
    if (!locked) onMoveStart?.(clip, event);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter') {
      event.stopPropagation();
      onSelect(clip.id, event.shiftKey);
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      data-clip-id={clip.id}
      data-clip-state={clip.failed ? 'failed' : clip.pending ? 'pending' : 'ready'}
      aria-label={`${label}, ${durSeconds} seconds, starts at ${startLabel}${statusSuffix}`}
      aria-pressed={selected}
      onClick={handleClick}
      onContextMenu={(ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        onSelect(clip.id, false);
        onContextMenu?.(clip, ev.clientX, ev.clientY);
      }}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      style={{ left: `${left}px`, width: `${width}px` }}
      className={`group absolute top-1 bottom-1 flex min-w-0 items-center overflow-hidden rounded-sm border px-1.5 text-left type-micro select-none transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none ${toneClass} ${selectionClass}`}
    >
      {clip.type === 'media' && !clip.pending && !clip.failed && clip.src && (
        <ClipCanvas
          projectId={projectId}
          clip={clip}
          fps={fps}
          pxPerFrame={pxPerFrame}
          clipLeftPx={left}
          clipWidthPx={width}
          rowHeightPx={rowHeightPx}
          scrollX={scrollX}
          viewportWidthPx={viewportWidthPx}
          derivedRevision={derivedRevision}
          drawScheduler={drawScheduler}
        />
      )}
      {clip.pending && (
        <div
          aria-hidden={true}
          className="pointer-events-none absolute inset-0 bg-primary/10 motion-safe:animate-pulse motion-reduce:animate-none"
        />
      )}
      {transitionWidth > 0 && (
        <div
          data-testid="clip-transition-badge"
          style={{ width: `${transitionWidth}px` }}
          aria-hidden={true}
          className="pointer-events-none absolute inset-y-0 left-0 border-r border-primary/40 bg-primary/15"
        />
      )}
      <div className="relative z-10 flex min-w-0 items-center gap-1 rounded-compact-control bg-canvas-panel/80 px-1 py-0.5">
        {clip.failed && <AlertCircle size={11} className="shrink-0 text-destructive" aria-hidden={true} />}
        <span className="truncate font-medium">{label}</span>
        {clip.pending && <span className="shrink-0 text-muted-foreground">Generating</span>}
        {clip.failed && <span className="shrink-0 font-medium text-destructive">Failed</span>}
      </div>
      {!locked && (
        <>
          <div
            data-trim-edge="start"
            aria-label={`Trim start of ${label}`}
            style={{ width: `${TRIM_HANDLE_WIDTH}px` }}
            onPointerDown={(ev) => onTrimStart?.(clip, 'start', ev)}
            className="absolute inset-y-0 left-0 z-20 cursor-ew-resize opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 hover:bg-primary/40"
          />
          <div
            data-trim-edge="end"
            aria-label={`Trim end of ${label}`}
            style={{ width: `${TRIM_HANDLE_WIDTH}px` }}
            onPointerDown={(ev) => onTrimStart?.(clip, 'end', ev)}
            className="absolute inset-y-0 right-0 z-20 cursor-ew-resize opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 hover:bg-primary/40"
          />
        </>
      )}
    </div>
  );
}
