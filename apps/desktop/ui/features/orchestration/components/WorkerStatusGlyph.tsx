import { Tooltip } from '@astryxdesign/core/Tooltip';

import { SemanticToken } from '../../../components/SemanticToken.js';
import { livenessLabel, type WorkerView } from '../model/contracts.js';
import { resolveWorkerLivenessToken } from '../model/worker-token.js';

/**
 * Semantic Token displaying the delegated worker's liveness status with a
 * single-word label and canonical semantic tone.
 */
export function WorkerStatusGlyph({ worker }: { worker: WorkerView }): React.JSX.Element {
  const fullLabel = livenessLabel(worker);
  const { label, tone } = resolveWorkerLivenessToken(worker.liveness);

  return (
    <Tooltip content={fullLabel} hasHoverIndication={false}>
      <SemanticToken
        tone={tone}
        label={label}
        className="shrink-0"
      />
    </Tooltip>
  );
}
