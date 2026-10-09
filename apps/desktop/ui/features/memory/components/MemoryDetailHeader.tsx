import type { MemoryRecord } from '../model/types.js';
import { SettingsButton, SettingsStatus } from '../../settings/public.js';
import { MemoryActor } from './MemoryActor.js';
import { MemoryTitle } from './MemoryTitle.js';

export function MemoryDetailHeader({ memory, userImageUrl, editing, onEdit }: {
  memory: MemoryRecord; userImageUrl?: string | null; editing: boolean; onEdit: () => void;
}): React.JSX.Element {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="type-display text-foreground"><MemoryTitle>{memory.title}</MemoryTitle></h1>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <MemoryActor actor={memory.created_by} userImageUrl={userImageUrl} />
          <SettingsStatus label={memory.status === 'archived' ? 'Archived' : 'Active'} tone="neutral" />
        </div>
      </div>
      {memory.status !== 'archived' && !editing && <SettingsButton label="Edit" variant="secondary" onClick={onEdit} />}
    </div>
  );
}
