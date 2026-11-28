import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import type { Fps } from 'exec-video/model';
import { HEADER_COLUMN_WIDTH, RULER_HEIGHT } from '../model/layout.js';
import { formatFrameSeconds } from '../model/time-format.js';
import type { VisibleFrameRange } from '../model/visible-range.js';
import { computeRulerTicks, frameToPx, pxToFrame } from '../model/zoom.js';
import { attachOwnerPointerDrag } from '../runtime/pointer-drag.js';
import type { ClipDragPreview } from '../runtime/useClipDrags.js';

export interface RulerProps {
  readonly frame?: number | undefined;
  readonly fps: Fps;
  readonly durationF: number;
  readonly pxPerFrame: number;
  readonly contentWidthPx: number;
  readonly visibleRange?: VisibleFrameRange;
  readonly dragPreview?: Pick<ClipDragPreview, 'start' | 'dur' | 'trimEdge'> | null;
  readonly onSeek: (frame: number) => void;
  readonly onScrubChange: (scrubbing: boolean) => void;
}

export function Ruler({
  frame = 0,
  fps,
  durationF,
  pxPerFrame,
  contentWidthPx,
  visibleRange,
  dragPreview,
  onSeek,
  onScrubChange,
}: RulerProps) {
  const stripRef = useRef<HTMLDivElement | null>(null);
  const cleanupScrubRef = useRef<(() => void) | null>(null);

  useEffect(() => () => { cleanupScrubRef.current?.(); }, []);

  const maxVisibleFrame = Math.max(durationF, Math.ceil(contentWidthPx / Math.max(0.25, pxPerFrame)));
  const startFrame = visibleRange ? visibleRange.startFrame : 0;
  const endFrame = visibleRange ? Math.min(maxVisibleFrame, visibleRange.endFrame) : maxVisibleFrame;
  const ticks = computeRulerTicks(startFrame, endFrame, fps, pxPerFrame);
  const dragEnd = dragPreview ? dragPreview.start + dragPreview.dur : 0;

  const seekFromClientX = (clientX: number) => {
    const el = stripRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, clientX - rect.left);
    onSeek(pxToFrame(x, pxPerFrame, Math.max(0, durationF)));
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || durationF <= 0) return;
    event.preventDefault();
    cleanupScrubRef.current?.();
    onScrubChange(true);
    seekFromClientX(event.clientX);
    cleanupScrubRef.current = attachOwnerPointerDrag(event.currentTarget.ownerDocument, {
      onMove: (ev) => seekFromClientX(ev.clientX),
      onEnd: () => {
        cleanupScrubRef.current = null;
        onScrubChange(false);
      },
    });
  };

  return (
    <>
      {/* This corner shares the ruler's row without joining its lower stacking context. */}
      <div
        aria-hidden
        data-testid="timeline-ruler-rail"
        style={{ width: HEADER_COLUMN_WIDTH, height: RULER_HEIGHT, marginBottom: -RULER_HEIGHT }}
        className="sticky top-0 left-0 z-50 shrink-0 border-r border-b border-border-strong bg-canvas-panel"
      />
      <div
        style={{ height: RULER_HEIGHT, paddingLeft: HEADER_COLUMN_WIDTH }}
        className="sticky top-0 z-20 flex min-w-full items-stretch border-b border-border-strong bg-canvas-panel select-none"
      >
        <div
          ref={stripRef}
          role="slider"
          aria-label="Timeline ruler"
          aria-disabled={durationF <= 0}
          aria-valuemin={0}
          aria-valuemax={Math.max(0, durationF)}
          aria-valuenow={frame}
          tabIndex={-1}
          style={{ width: `${contentWidthPx}px` }}
          onPointerDown={onPointerDown}
          className={`relative h-full shrink-0 overflow-clip ${durationF > 0 ? 'cursor-ew-resize' : 'cursor-default'}`}
        >
          {ticks.map((tick) => (
            <div
              key={tick.frame}
              style={{ left: `${tick.x}px` }}
              className="pointer-events-none absolute top-0 bottom-0"
            >
              <div className={`absolute bottom-0 w-px ${tick.major ? 'h-2 bg-border-strong' : 'h-1 bg-border'}`} />
              {tick.label && (
                <span className="absolute top-1.5 left-1.5 type-micro text-muted-foreground tabular-nums">
                  {tick.label}
                </span>
              )}
            </div>
          ))}
          {dragPreview && (
            <div aria-hidden="true" className="pointer-events-none contents">
              <div data-testid="timeline-drag-marker"
                style={{ left: frameToPx(dragPreview.trimEdge === 'end' ? dragEnd : dragPreview.start, pxPerFrame) }}
                className="absolute bottom-0 z-10 h-2 w-px bg-foreground">
                <div className="absolute left-1/2 size-1 -translate-x-1/2 rounded-full bg-foreground" />
              </div>
              <div data-testid="timeline-drag-timing" style={{ left: HEADER_COLUMN_WIDTH + 6 }}
                className="sticky z-10 mt-0.5 ml-1.5 flex h-4 w-max items-center gap-2.5 rounded-compact-control border border-border-strong bg-canvas-panel px-2 type-micro tabular-nums">
                <span><span className="text-muted-foreground">Start </span>{formatFrameSeconds(dragPreview.start, fps)}</span>{' '}
                <span><span className="text-muted-foreground">End </span>{formatFrameSeconds(dragEnd, fps)}</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
