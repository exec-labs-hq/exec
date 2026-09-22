import { Token, type TokenColor } from '@astryxdesign/core/Token';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { livenessLabel, type WorkerView } from '../model/contracts.js';

/**
 * Astryx Token displaying the delegated worker's liveness status with a
 * single-word label and standard semantic color.
 */
export function WorkerStatusGlyph({ worker }: { worker: WorkerView }): React.JSX.Element {
  const fullLabel = livenessLabel(worker);
  const word = workerStatusWord(worker.liveness);
  const color = workerTokenColor(worker.liveness);

  return (
    <Tooltip content={fullLabel} hasHoverIndication={false}>
      <Token
        size="sm"
        color={color}
        label={word}
        className="shrink-0"
      />
    </Tooltip>
  );
}

function workerStatusWord(liveness: WorkerView['liveness']): string {
  switch (liveness) {
    case 'ready':
      return 'Ready';
    case 'working':
      return 'Working';
    case 'waiting_for_children':
      return 'Waiting';
    case 'needs_parent':
      return 'Review';
    case 'starting':
      return 'Starting';
    case 'queued':
      return 'Queued';
    case 'quiet':
      return 'Idle';
    case 'stopping':
      return 'Stopping';
    case 'stopped':
      return 'Stopped';
    case 'failed':
      return 'Failed';
  }
}

function workerTokenColor(liveness: WorkerView['liveness']): TokenColor {
  switch (liveness) {
    case 'ready':
      return 'green';
    case 'working':
    case 'waiting_for_children':
      return 'blue';
    case 'needs_parent':
    case 'stopping':
      return 'yellow';
    case 'starting':
      return 'cyan';
    case 'failed':
      return 'red';
    case 'queued':
    case 'quiet':
    case 'stopped':
    default:
      return 'gray';
  }
}
