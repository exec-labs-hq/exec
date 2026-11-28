import type { RefObject } from 'react';
import { HEADER_COLUMN_WIDTH, RULER_HEIGHT } from '../model/layout.js';

export interface PlayheadProps {
  readonly viewportHeightPx: number;
  readonly playheadRef: RefObject<HTMLDivElement | null>;
  /** The frame-zero pin overhangs the ruler corner when the timeline is at its left edge. */
  readonly atOrigin?: boolean;
}

const PIN_HEIGHT_PX = 12;
const PIN_TOP_PX = RULER_HEIGHT - PIN_HEIGHT_PX - 2;
/** The cap tapers to a point on the line at the marked frame. */
const PIN_SHAPE = 'polygon(0 0, 100% 0, 100% 62%, 50% 100%, 0 62%)';

/**
 * The hairline and its pin. It ignores the pointer on purpose: the ruler under the pin scrubs, so pressing the
 * pin and dragging moves it, and clips under the line stay clickable.
 */
export function Playhead({ playheadRef, viewportHeightPx, atOrigin = false }: PlayheadProps) {
  return (
    // The full-height wrapper bounds the sticky line at both ends of the scroll range.
    <div style={{ left: `${HEADER_COLUMN_WIDTH}px`, top: `${PIN_TOP_PX}px` }}
      className={`pointer-events-none absolute bottom-0 ${atOrigin ? 'z-50' : 'z-30'}`} aria-hidden={true}>
      <div
        ref={playheadRef}
        data-testid="timeline-playhead"
        className="sticky w-px bg-primary will-change-transform"
        style={{ top: PIN_TOP_PX, height: Math.max(0, viewportHeightPx - PIN_TOP_PX), transform: 'translate3d(0px, 0, 0)' }}
      >
        <div
          style={{ height: `${PIN_HEIGHT_PX}px`, clipPath: PIN_SHAPE }}
          className="absolute top-0 left-1/2 w-2.5 -translate-x-1/2 bg-primary"
        />
      </div>
    </div>
  );
}
