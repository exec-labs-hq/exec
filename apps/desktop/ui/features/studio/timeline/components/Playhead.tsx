import type { RefObject } from 'react';
import { HEADER_COLUMN_WIDTH } from '../model/layout.js';

export interface PlayheadProps {
  readonly playheadRef: RefObject<HTMLDivElement | null>;
}

export function Playhead({ playheadRef }: PlayheadProps) {
  return (
    <div
      style={{ left: `${HEADER_COLUMN_WIDTH}px` }}
      className="pointer-events-none absolute top-0 bottom-0 z-30"
      aria-hidden={true}
    >
      <div
        ref={playheadRef}
        data-testid="timeline-playhead"
        className="relative h-full w-px bg-primary will-change-transform"
        style={{ transform: 'translate3d(0px, 0, 0)' }}
      >
        <div className="absolute -top-0.5 -left-1 h-2 w-2.5 rounded-compact-control bg-primary" />
      </div>
    </div>
  );
}
