import type { TimelineDropInsertionLineState } from '../model/drop-insert.js';
import { HEADER_COLUMN_WIDTH } from '../model/layout.js';
import { frameToPx } from '../model/zoom.js';

export interface DropInsertionLineProps {
  readonly indicator: TimelineDropInsertionLineState | null;
  readonly pxPerFrame: number;
}

export function DropInsertionLine({ indicator, pxPerFrame }: DropInsertionLineProps) {
  if (!indicator) return null;
  const leftPx = HEADER_COLUMN_WIDTH + frameToPx(indicator.frame, pxPerFrame);

  return (
    <>
      <div
        data-testid="timeline-drop-insertion-line"
        aria-hidden={true}
        style={{
          left: `${leftPx}px`,
          top: `${indicator.topPx}px`,
          height: `${indicator.heightPx}px`,
        }}
        className="pointer-events-none absolute z-30 w-0.5 bg-primary"
      >
        <span className="absolute -top-1 -left-1 h-2.5 w-2.5 rounded-pill bg-primary" />
      </div>
      {indicator.rowEdgeY !== null && (
        <div
          data-testid="timeline-drop-track-line"
          aria-hidden={true}
          style={{ top: `${indicator.rowEdgeY}px`, left: `${HEADER_COLUMN_WIDTH}px` }}
          className="pointer-events-none absolute right-0 z-30 h-0.5 bg-primary/80"
        />
      )}
    </>
  );
}
