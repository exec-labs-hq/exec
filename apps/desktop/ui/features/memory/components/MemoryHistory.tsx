import { MemoryActor, memoryActorName } from './MemoryActor.js';
import { normalizeEpochMs } from '../model/time.js';
import type { MemoryEvent, MemoryEventAction } from '../model/types.js';

const ACTION_COPY: Record<MemoryEventAction, string> = {
  created: 'Created',
  extended: 'Added a line',
  confirmed: 'Confirmed again',
  edited: 'Edited',
  replaced: 'Replaced by a newer memory',
  archived: 'Archived',
  restored: 'Restored',
  blocked_attempt: 'Tried to add this again (blocked)',
  recovery_resolved: 'Kept current files after an interrupted change',
};

function formatDate(timestamp: number): string {
  const date = new Date(normalizeEpochMs(timestamp)).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
  return date.slice(0, 1).toLocaleUpperCase() + date.slice(1).toLocaleLowerCase();
}

export interface MemoryHistoryProps {
  events: MemoryEvent[];
  userImageUrl?: string | null;
}

export function MemoryHistory({ events, userImageUrl }: MemoryHistoryProps): React.JSX.Element | null {
  if (events.length === 0) return null;
  return (
    <div className="divide-y divide-border">
      {events.map((event) => (
        <div key={event.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
          <MemoryActor
            actor={event.actor}
            userImageUrl={userImageUrl}
            label={event.action === 'blocked_attempt'
              ? `${memoryActorName(event.actor)} ${ACTION_COPY[event.action]}`
              : `${ACTION_COPY[event.action]} by ${memoryActorName(event.actor)}`}
          />
          <time
            dateTime={new Date(normalizeEpochMs(event.created_at)).toISOString()}
            className="shrink-0 type-micro tabular-nums text-muted-foreground"
          >
            {formatDate(event.created_at)}
          </time>
        </div>
      ))}
    </div>
  );
}
