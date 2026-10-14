import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { ArchiveGlyph, ChevronRightGlyph, UndoGlyph } from '../../../components/icons/index.js';
import { SettingsStatus } from '../../settings/public.js';
import { MemoryActor } from './MemoryActor.js';
import { MemoryLines } from './MemoryLines.js';
import { MemoryTitle } from './MemoryTitle.js';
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

const ICON_ACTION =
  'shrink-0 rounded-sm p-1.5 text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40';

export function MemoryRow({ memory, userImageUrl, onOpen, onArchive, onRestore, busyAction }: MemoryRowProps): React.JSX.Element {
  const archived = memory.status === 'archived';
  const showArchive = memory.status === 'active';
  const busy = busyAction !== null && busyAction !== undefined;
  return (
    <div className="group flex w-full items-center gap-2 px-3.5 py-3 transition-colors duration-(--duration-fast) interactive-surface has-[:focus-visible]:bg-overlay-hover">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="min-w-0 flex-1">
          <h3 className={`truncate type-caption font-semibold ${archived ? 'text-muted-foreground' : 'text-foreground'}`}><MemoryTitle>{memory.title}</MemoryTitle></h3>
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
      </button>
      {showArchive && (
        <Tooltip content="Archive">
          <button type="button" aria-label={`Archive ${memory.title}`} onClick={onArchive} disabled={busy} className={ICON_ACTION}>
            <Icon icon={ArchiveGlyph} size="xsm" color="inherit" />
          </button>
        </Tooltip>
      )}
      {archived && (
        <Tooltip content="Restore">
          <button
            type="button"
            aria-label={`Restore ${memory.title}`}
            aria-busy={busyAction === 'restore'}
            onClick={onRestore}
            disabled={busy}
            className={ICON_ACTION}
          >
            <Icon icon={UndoGlyph} size="xsm" color="inherit" />
          </button>
        </Tooltip>
      )}
      <span
        data-memory-row-chevron
        aria-hidden="true"
        onClick={onOpen}
        className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) group-hover:text-foreground"
      >
        <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
      </span>
    </div>
  );
}
