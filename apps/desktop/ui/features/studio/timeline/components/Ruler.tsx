import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import type { Fps } from 'exec-video/model';
import { HEADER_COLUMN_WIDTH, RULER_HEIGHT } from '../model/layout.js';
import type { VisibleFrameRange } from '../model/visible-range.js';
import { computeRulerTicks, pxToFrame } from '../model/zoom.js';
import { attachOwnerPointerDrag } from '../runtime/pointer-drag.js';

export interface RulerProps {
  readonly fps: Fps;
  readonly durationF: number;
  readonly pxPerFrame: number;
  readonly contentWidthPx: number;
  readonly visibleRange?: VisibleFrameRange;
  readonly onSeek: (frame: number) => void;
  readonly onScrubChange: (scrubbing: boolean) => void;
}

export function Ruler({
  fps,
  durationF,
  pxPerFrame,
  contentWidthPx,
  visibleRange,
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

  const seekFromClientX = (clientX: number) => {
    const el = stripRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, clientX - rect.left);
    onSeek(pxToFrame(x, pxPerFrame, Math.max(0, durationF)));
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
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
    <div
      style={{ height: `${RULER_HEIGHT}px` }}
      className="sticky top-0 z-20 flex min-w-full items-stretch border-b border-border bg-canvas-panel select-none"
    >
      <div
        style={{ width: `${HEADER_COLUMN_WIDTH}px` }}
        className="sticky left-0 z-20 shrink-0 border-r border-border bg-canvas-panel"
      />
      <div
        ref={stripRef}
        role="slider"
        aria-label="Timeline ruler"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, durationF)}
        aria-valuenow={0}
        tabIndex={-1}
        style={{ width: `${contentWidthPx}px` }}
        onPointerDown={onPointerDown}
        className="relative h-full shrink-0 cursor-ew-resize overflow-hidden"
      >
        {ticks.map((tick) => (
          <div
            key={tick.frame}
            style={{ left: `${tick.x}px` }}
            className="pointer-events-none absolute top-0 bottom-0"
          >
            <div className={tick.major ? 'h-full w-px bg-border-strong' : 'mt-3 h-2 w-px bg-border'} />
            {tick.label && (
              <span className="absolute top-0.5 left-1 type-micro text-muted-foreground tabular-nums">
                {tick.label}
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
