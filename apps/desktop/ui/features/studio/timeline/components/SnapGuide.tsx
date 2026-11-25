import { HEADER_COLUMN_WIDTH } from '../model/layout.js';
import type { SnapGuideLine } from '../model/snap.js';
import { frameToPx } from '../model/zoom.js';

export interface SnapGuideProps {
  readonly guide: SnapGuideLine | null;
  readonly pxPerFrame: number;
}

export function SnapGuide({ guide, pxPerFrame }: SnapGuideProps) {
  if (!guide) return null;
  const x = HEADER_COLUMN_WIDTH + frameToPx(guide.frame, pxPerFrame);

  return (
    <div
      data-testid="timeline-snap-guide"
      data-snap-kind={guide.kind}
      style={{ left: `${x}px` }}
      aria-hidden={true}
      className="pointer-events-none absolute top-0 bottom-0 z-30 w-px bg-primary"
    />
  );
}
