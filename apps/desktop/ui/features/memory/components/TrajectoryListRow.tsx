import { memo } from 'react';
import type { ProcessingState } from '../model/processing.js';
import type { TrajectoryRecord } from '../model/types.js';
import { TrajectoryRow } from './TrajectoryRow.js';

export interface TrajectoryListRowProps {
  trajectory: TrajectoryRecord;
  projectName?: string | null;
  processingState?: ProcessingState | null;
  onOpen: (trajectoryId: string) => void;
  onProcess?: (trajectoryId: string) => void;
}

/**
 * One row of a list that can hold thousands. Taking id-based handlers lets memo
 * skip every row whose own data is unchanged, so "Load more" redraws only the
 * new page instead of the whole list.
 */
export const TrajectoryListRow = memo(function TrajectoryListRow({
  trajectory,
  projectName,
  processingState,
  onOpen,
  onProcess,
}: TrajectoryListRowProps): React.JSX.Element {
  return (
    <TrajectoryRow
      trajectory={trajectory}
      projectName={projectName}
      processingState={processingState}
      onClick={() => onOpen(trajectory.id)}
      onProcess={onProcess ? () => onProcess(trajectory.id) : undefined}
    />
  );
});
