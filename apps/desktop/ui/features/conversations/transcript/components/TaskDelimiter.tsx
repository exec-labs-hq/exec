import type { JSX } from 'react';

import type { TaskMarker } from '../model/task-markers.js';

/**
 * Immutable scrollback boundary for one observed plan task.
 *
 * It deliberately contains no live task state or counts: those facts belong
 * to the current-task strip, not to historical transcript entries.
 */
export function TaskDelimiter({ marker }: { marker: TaskMarker }): JSX.Element {
  return (
    <div
      role="separator"
      aria-label={`Start of ${marker.execTaskId} ${marker.title}`}
      className="flex items-center gap-2 pt-2"
    >
      <span aria-hidden="true" className="shrink-0 font-mono type-hint normal-case tracking-normal text-muted-foreground">
        {marker.execTaskId}
      </span>
      <span aria-hidden="true" className="min-w-0 shrink truncate type-hint normal-case tracking-normal text-muted-foreground">
        {marker.title}
      </span>
      <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-border" />
    </div>
  );
}
