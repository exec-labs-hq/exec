import { memo } from 'react';
import type { ChatProcessing } from '../model/chat-processing.js';
import type { TrajectoryRecord } from '../model/types.js';
import { TrajectoryRow } from './TrajectoryRow.js';

export interface TrajectoryListRowProps {
  trajectory: TrajectoryRecord;
  /** Only in lists that span projects: the name, or `null` for a chat with none. */
  projectName?: string | null;
  processing?: ChatProcessing;
  pending?: boolean;
  disabled?: boolean;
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
  processing,
  pending,
  disabled,
  onOpen,
  onProcess,
}: TrajectoryListRowProps): React.JSX.Element {
  return (
    <TrajectoryRow
      trajectory={trajectory}
      projectName={projectName}
      processing={processing}
      pending={pending}
      disabled={disabled}
      onClick={() => onOpen(trajectory.id)}
      onProcess={onProcess ? () => onProcess(trajectory.id) : undefined}
    />
  );
});
