import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { SemanticToken } from '../../../components/SemanticToken.js';
import { PriorityUrgentGlyph } from '../../../components/icons/index.js';
import { resolveTrajectoryTokenTone } from '../model/token-tone.js';
import type { TrajectoryOutcomeView } from '../model/trajectory-display.js';

/** How the session itself ended. Not to be confused with its processing state. */
export function SessionOutcomeToken({ outcome }: { outcome: TrajectoryOutcomeView }): React.JSX.Element {
  return (
    <Tooltip content={outcome.description} hasHoverIndication={false}>
      <span tabIndex={0} className="inline-flex shrink-0 outline-none">
        <SemanticToken
          tone={resolveTrajectoryTokenTone(outcome.tone, outcome.label)}
          label={outcome.label}
          icon={outcome.tone === 'danger' ? <Icon icon={PriorityUrgentGlyph} size="xsm" color="inherit" /> : undefined}
          className="shrink-0"
        />
      </span>
    </Tooltip>
  );
}
