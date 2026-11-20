import { useMemo } from 'react';
import { BotAvatar } from '../../../components/BotAvatar.js';
import {
  Table,
  pixel,
  proportional,
  useTableSelection,
  type TableColumn,
} from '@astryxdesign/core/Table';
import type { ArchiveItem } from './model/archive-items.js';
import { SettingsButton } from '../primitives/public.js';

type ArchiveRow = { key: string; item: ArchiveItem };

export function ArchiveTable({
  items,
  selected,
  busy,
  hasMore,
  toggle,
  selectAll,
  requestDelete,
  restoringKey,
  unarchive,
}: {
  items: ArchiveItem[];
  hasMore: boolean;
  selected: Set<string>;
  busy: boolean;
  toggle: (id: string) => void;
  selectAll: () => void;
  requestDelete: (ids: string[]) => void;
  restoringKey: string | null;
  unarchive: (key: string) => Promise<void>;
}): React.JSX.Element {
  const data = useMemo(() => items.map((item) => ({ key: item.key, item })), [items]);
  const all = items.length > 0 && items.every((item) => selected.has(item.key));
  const selection = useTableSelection<ArchiveRow>({
    getIsItemSelected: (row) => selected.has(row.key),
    getIsAllSelected: () => all,
    getIsIndeterminate: () => selected.size > 0 && !all,
    getIsItemEnabled: () => !busy,
    getRowLabel: ({ item }) => item.title,
    onSelectItem: ({ item }) => {
      if (!busy) toggle(item.key);
    },
    onSelectAll: () => {
      if (!busy) selectAll();
    },
  });
  const columns: TableColumn<ArchiveRow>[] = [
    {
      key: 'name',
      header: 'Name',
      width: proportional(1),
      renderCell: ({ item }) => (
        <div className="min-w-0">
          <p className="flex min-w-0 items-center gap-2 type-button leading-normal text-foreground">
            {item.appearance && <BotAvatar preset={item.appearance} size="sm" />}
            <span className="truncate">{item.title}</span>
          </p>
          <p className="mt-1 type-hint normal-case leading-snug tracking-normal text-muted-foreground">{item.subtitle}</p>
          {item.folderMissing && (
            <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">
              Folder was already missing; chat history kept.
            </p>
          )}
        </div>
      ),
    },
    {
      key: 'archived',
      header: 'Archived',
      width: pixel(128),
      renderCell: ({ item }) => (
        <span className="type-hint normal-case tracking-normal tabular-nums whitespace-nowrap text-muted-foreground">
          {item.archivedAt
            ? new Date(item.archivedAt * 1000).toLocaleDateString()
            : 'Archived'}
        </span>
      ),
    },
    {
      key: 'actions',
      header: <span className="sr-only">Actions</span>,
      width: pixel(256),
      align: 'end',
      renderCell: ({ item }) => (
        <div className="flex items-center justify-end gap-2">
          <SettingsButton
            label="Unarchive"
            ariaLabel={`Unarchive ${item.title}`}
            variant="quiet"
            disabled={busy}
            busy={restoringKey === item.key}
            busyLabel="Unarchiving..."
            onClick={() => { void unarchive(item.key); }}
          />
          <SettingsButton
            label="Delete"
            ariaLabel={`Delete ${item.title}`}
            variant="danger"
            disabled={busy}
            onClick={() => requestDelete([item.key])}
          />
        </div>
      ),
    },
  ];
  return (
    <section className="mt-6" aria-label="Archived items">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="type-hint normal-case tracking-normal text-muted-foreground" aria-live="polite">
          {selected.size ? `${selected.size} selected` : `${items.length} archived ${items.length === 1 ? 'item' : 'items'}`}
          {hasMore && <span className="ml-2">Selection includes shown items</span>}
        </p>
        <SettingsButton
          label={selected.size ? `Delete selected (${selected.size})` : 'Delete selected'}
          variant="danger"
          disabled={!selected.size || busy}
          busy={busy && restoringKey === null}
          busyLabel="Deleting..."
          onClick={() => requestDelete([...selected])}
        />
      </div>
      <fieldset
        disabled={busy}
        className={
          'min-w-0 overflow-hidden rounded-card border border-border bg-card p-0 '
          + '[--text-body-size:var(--type-button-size)] [--text-label-size:var(--type-hint-size)] '
          + '[&_td:not(:first-child)]:px-4! [&_td]:py-2.5! '
          + '[&_th:not(:first-child)]:px-4! [&_th]:py-2.5! '
          + '[&_.astryx-checkbox-indicator]:size-4! [&_.astryx-checkbox-indicator]:rounded-compact-control!'
        }
      >
        <legend className="sr-only">Archived item selection</legend>
        <Table<ArchiveRow>
          aria-label="Archived items"
          data={data}
          columns={columns}
          idKey="key"
          plugins={{ selection }}
          density="compact"
          dividers="rows"
          hasHover
        />
      </fieldset>
    </section>
  );
}
