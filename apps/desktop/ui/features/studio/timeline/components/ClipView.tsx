import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { Clip, Fps } from 'exec-video/model';
import { PriorityUrgentGlyph } from '../../../../components/icons/index.js';
import { supportsClipRange } from '../model/clip-range.js';
import { MIN_CLIP_WIDTH_PX, TRIM_HANDLE_WIDTH } from '../model/layout.js';
import { formatRulerLabel } from '../model/time-format.js';
import { TRACK_TINT } from '../model/track-tint.js';
import { frameToPx, pxToFrame } from '../model/zoom.js';
import type { CanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import type { ClipRangeInteraction } from '../runtime/useClipRange.js';
import { ClipCanvas } from './ClipCanvas.js';

export interface ClipMenuTarget {
  readonly x: number;
  readonly y: number;
  readonly anchor: HTMLElement;
  readonly frame?: number;
}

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
  readonly rangeTool?: ClipRangeInteraction | undefined;
  readonly onSelect: (clipId: string, additive: boolean) => void;
  readonly onMoveStart?: (clip: Clip, event: ReactPointerEvent<HTMLElement>) => void;
  readonly onTrimStart?: (clip: Clip, edge: 'start' | 'end', event: ReactPointerEvent<HTMLElement>) => void;
  readonly onContextMenu?: ((clip: Clip, target: ClipMenuTarget) => void) | undefined;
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

/** Wide enough for the duration to sit beside the name without crowding it. */
const SHOW_DURATION_PX = 112;
/** Reserve a tall grab surface when the side grips would crowd the clip body. */
const COMPACT_TRIM_THRESHOLD_PX = 32;

export function ClipView({
  projectId, clip, displayStart, displayDur, fps, pxPerFrame, rowHeightPx, scrollX, viewportWidthPx,
  derivedRevision, drawScheduler, selected, locked, rangeTool, onSelect, onMoveStart, onTrimStart, onContextMenu,
}: ClipViewProps) {
  const left = frameToPx(displayStart, pxPerFrame);
  const width = Math.max(MIN_CLIP_WIDTH_PX, frameToPx(displayDur, pxPerFrame));
  const compactTrim = width < COMPACT_TRIM_THRESHOLD_PX;
  const trimStyle = { width: TRIM_HANDLE_WIDTH, maxWidth: compactTrim ? '50%' : undefined };
  const trimHandleClass = `absolute z-20 cursor-ew-resize bg-primary/20 opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 group-focus-visible:opacity-100 hover:bg-primary/50 ${compactTrim ? 'bottom-0 h-3' : 'inset-y-0'}`;
  const label = defaultClipLabel(clip);
  const startLabel = formatRulerLabel(displayStart, fps);
  const durSeconds = Math.max(0.1, Math.round((displayDur / fps) * 10) / 10);
  const statusSuffix = clip.failed ? ', failed' : clip.pending ? ', generating' : '';

  // The clip's text colour is the tint: the waveform and film strip are drawn in currentColor. The label sets its own.
  const toneClass = clip.failed
    ? 'border-destructive/60 bg-destructive/15 text-destructive'
    : clip.pending
      ? 'border-dashed border-border-strong bg-muted text-muted-foreground'
      : TRACK_TINT.clip;
  const selectionClass = selected ? 'z-10 border-primary ring-2 ring-primary/60' : '';
  const transitionFrames = clip.type === 'media' && clip.transition ? clip.transition.frames : 0;
  const transitionWidth = transitionFrames > 0 ? Math.min(width, frameToPx(transitionFrames, pxPerFrame)) : 0;
  const canSelectRange = Boolean(rangeTool && !locked && supportsClipRange(clip));
  const range = rangeTool?.range?.clipId === clip.id ? rangeTool.range : null;

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (rangeTool) return;
    onSelect(clip.id, event.shiftKey || event.metaKey || event.ctrlKey);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    if (rangeTool) {
      if (canSelectRange) { onSelect(clip.id, false); rangeTool.start(clip, event); }
      return;
    }
    if (!selected && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
      onSelect(clip.id, false);
    }
    if (!locked) onMoveStart?.(clip, event);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter') {
      event.stopPropagation();
      onSelect(clip.id, event.shiftKey);
    } else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
      onSelect(clip.id, false);
      const anchor = event.currentTarget;
      const rect = anchor.getBoundingClientRect();
      onContextMenu?.(clip, { anchor, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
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
        const anchor = ev.currentTarget;
        const frame = displayStart + pxToFrame(ev.clientX - anchor.getBoundingClientRect().left, pxPerFrame, displayDur);
        onContextMenu?.(clip, { anchor, x: ev.clientX, y: ev.clientY, frame });
      }}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      style={{ left: `${left}px`, width: `${width}px` }}
      className={`group absolute top-1 bottom-1 flex min-w-0 flex-col overflow-hidden rounded-compact-control border px-2 pt-1 text-left type-micro select-none transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${toneClass} ${selectionClass} ${canSelectRange ? 'cursor-crosshair touch-none' : locked || rangeTool ? '' : 'cursor-grab active:cursor-grabbing'}`}
    >
      {clip.type === 'media' && !clip.pending && !clip.failed && clip.src && (
        <ClipCanvas projectId={projectId} clip={clip} fps={fps} pxPerFrame={pxPerFrame} clipLeftPx={left} clipWidthPx={width}
          rowHeightPx={rowHeightPx} scrollX={scrollX} viewportWidthPx={viewportWidthPx} derivedRevision={derivedRevision} drawScheduler={drawScheduler} />
      )}
      {clip.type === 'media' && clip.mediaKind !== 'audio' && !clip.pending && !clip.failed && (
        // Keeps the name readable over bright frames.
        <div aria-hidden={true} className="pointer-events-none absolute inset-x-0 top-0 h-6 bg-linear-to-b from-canvas-floor/90 to-transparent" />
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
      {range && <div aria-hidden="true" data-testid="clip-range-highlight" data-range-start={range.start} data-range-end={range.end}
        style={{ left: frameToPx(range.start - displayStart, pxPerFrame), width: frameToPx(range.end - range.start, pxPerFrame) }}
        className="pointer-events-none absolute inset-y-0 z-10 border-x border-primary bg-primary/35" />}
      <div className="relative z-10 flex min-w-0 items-center gap-1 leading-4">
        {clip.failed && <span aria-hidden={true} className="shrink-0 text-destructive"><Icon icon={PriorityUrgentGlyph} size="xsm" color="inherit" /></span>}
        <span className="truncate type-caption font-medium text-foreground">{label}</span>
        {clip.pending && <span className="shrink-0 text-muted-foreground">Generating</span>}
        {clip.failed && <span className="shrink-0 font-medium text-destructive">Failed</span>}
        {!clip.pending && !clip.failed && width >= SHOW_DURATION_PX && (
          <span aria-hidden className="ml-auto shrink-0 pl-1 text-muted-foreground tabular-nums">{durSeconds}s</span>
        )}
      </div>
      {!locked && !rangeTool && (
        <>
          <div
            data-trim-edge="start"
            aria-label={`Trim start of ${label}`}
            style={trimStyle}
            onPointerDown={(ev) => onTrimStart?.(clip, 'start', ev)}
            className={`${trimHandleClass} left-0`}
          />
          <div
            data-trim-edge="end"
            aria-label={`Trim end of ${label}`}
            style={trimStyle}
            onPointerDown={(ev) => onTrimStart?.(clip, 'end', ev)}
            className={`${trimHandleClass} right-0`}
          />
        </>
      )}
    </div>
  );
}
