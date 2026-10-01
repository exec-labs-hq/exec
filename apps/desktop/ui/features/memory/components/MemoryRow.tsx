import { Icon } from '@astryxdesign/core/Icon';
import { ArchiveGlyph, ChevronRightGlyph } from '../../../components/icons/index.js';
import { SettingsButton, SettingsStatus } from '../../settings/public.js';
import { MemoryActor } from './MemoryActor.js';
import { MemoryLines } from './MemoryLines.js';
import type { MemoryRecord } from '../model/types.js';

export interface MemoryRowProps {
  memory: MemoryRecord;
  userImageUrl?: string | null;
  onOpen: () => void;
  onArchive: () => void;
  onRestore: () => void;
  busyAction?: 'archive' | 'restore' | null;
}

function formatRelativeTime(timestamp: number): string {
  const milliseconds = timestamp < 1_000_000_000_000 ? timestamp * 1_000 : timestamp;
  const diffMinutes = Math.floor((Date.now() - milliseconds) / 60_000);
  if (diffMinutes < 1) return 'just now';
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  if (diffMinutes < 24 * 60) return `${Math.floor(diffMinutes / 60)}h ago`;
  return new Date(milliseconds).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function MemoryRow({ memory, userImageUrl, onOpen, onArchive, onRestore, busyAction }: MemoryRowProps): React.JSX.Element {
  const archived = memory.status === 'archived';
  const showArchive = memory.status === 'active';
  return (
    <div className="group flex w-full items-center gap-2 px-3.5 py-3 transition-colors duration-(--duration-fast) hover:bg-muted/30">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="min-w-0 flex-1">
          <h3 className={`truncate type-caption font-semibold ${archived ? 'text-muted-foreground' : 'text-foreground'}`}>{memory.title}</h3>
          <p className="mt-0.5 line-clamp-1 type-caption text-muted-foreground">{memory.body}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <MemoryActor
              actor={memory.created_by}
              userImageUrl={userImageUrl}
            />
            {archived && <span className="type-micro text-muted-foreground">Archived {formatRelativeTime(memory.archived_at ?? memory.updated_at)}</span>}
            <MemoryLines lines={memory.labels.slice(0, 3)} />
          </div>
        </div>
        {archived && <span data-memory-row-status className="flex shrink-0 items-center justify-center"><SettingsStatus label="Archived" tone="neutral" /></span>}
        <span data-memory-row-chevron aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) group-hover:text-foreground">
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      </button>
      {showArchive && (
        <button
          type="button"
          aria-label={`Archive ${memory.title}`}
          onClick={onArchive}
          disabled={busyAction !== null && busyAction !== undefined}
          className="shrink-0 rounded-sm p-1.5 text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
        >
          <Icon icon={ArchiveGlyph} size="xsm" color="inherit" />
        </button>
      )}
      {archived && (
        <SettingsButton
          label="Restore"
          variant="secondary"
          onClick={onRestore}
          busy={busyAction === 'restore'}
          busyLabel="Restoring"
          disabled={busyAction === 'archive'}
        />
      )}
    </div>
  );
}
