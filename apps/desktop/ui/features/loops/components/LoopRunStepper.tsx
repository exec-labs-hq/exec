import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { ChevronLeftGlyph, ChevronRightGlyph } from '../../../components/icons/index.js';
import type { RunNeighbours } from '../runtime/useRunNeighbours.js';

/** Moves between this Loop's Runs without going back to the history. Hidden when there is nowhere to go. */
export function LoopRunStepper({
  neighbours,
  onOpenRun,
}: {
  neighbours: RunNeighbours;
  onOpenRun: (runId: string) => void;
}): React.JSX.Element | null {
  const { loading, older, newer } = neighbours;
  if (!loading && !older && !newer) return null;
  // Astryx keeps a disabled button with a tooltip focusable while navigation is loading.
  const tooltip = loading ? 'Loading Run navigation' : undefined;
  return (
    <nav aria-label="Runs" aria-busy={loading} className="flex items-center gap-0.5">
      <Button
        label="Previous Run"
        variant="ghost"
        size="sm"
        isIconOnly
        icon={<Icon icon={ChevronLeftGlyph} size="xsm" color="inherit" />}
        isDisabled={loading || !older}
        tooltip={tooltip}
        onClick={() => !loading && older && onOpenRun(older)}
      />
      <Button
        label="Next Run"
        variant="ghost"
        size="sm"
        isIconOnly
        icon={<Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />}
        isDisabled={loading || !newer}
        tooltip={tooltip}
        onClick={() => !loading && newer && onOpenRun(newer)}
      />
    </nav>
  );
}
