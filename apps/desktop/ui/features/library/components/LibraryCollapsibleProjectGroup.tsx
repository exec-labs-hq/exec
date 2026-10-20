import { useState, type ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph, ChevronRightGlyph, FolderGlyph } from '../../../components/icons/index.js';
import type { LibraryProjectGroup } from '../model/filter-items.js';
import type { LibraryItem } from '../model/types.js';
import { LibraryItemRow } from './LibraryItemRow.js';

export function LibraryCollapsibleProjectGroup({
  group,
  openingId,
  onOpen,
  children,
}: {
  group: LibraryProjectGroup;
  openingId: string | null;
  onOpen: (item: LibraryItem) => void;
  children?: ReactNode;
}): React.JSX.Element {
  const [collapsed, setCollapsed] = useState(false);

  return (
    <section className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={!collapsed}
        aria-label={`Toggle ${group.repositoryName}`}
        onClick={() => setCollapsed(current => !current)}
        className="group flex w-full cursor-pointer items-center justify-between gap-3 rounded-sm px-1 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span
            data-toggle-icon
            className="flex size-5 shrink-0 items-center justify-center rounded-sm border border-border/60 bg-muted/60 text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:border-border hover:bg-accent hover:text-foreground group-hover:border-border group-hover:bg-accent group-hover:text-foreground"
          >
            <Icon
              icon={collapsed ? ChevronRightGlyph : ChevronDownGlyph}
              size="xsm"
              color="inherit"
            />
          </span>
          <span className="flex shrink-0 items-center justify-center text-muted-foreground">
            <Icon icon={FolderGlyph} size="xsm" color="inherit" />
          </span>
          <span className="truncate type-caption font-medium text-foreground">
            {group.repositoryName}
          </span>
          <span className="inline-flex min-w-4 shrink-0 items-center justify-center rounded-pill bg-muted px-1.5 py-0.5 tabular-nums text-[10px] font-medium leading-none text-muted-foreground">
            {group.items.length}
          </span>
        </span>
      </button>

      {!collapsed && (children ?? (
        <div className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline">
          {group.items.map(item => (
            <LibraryItemRow
              key={item.id}
              item={item}
              opening={openingId === item.id}
              onOpen={() => onOpen(item)}
            />
          ))}
        </div>
      ))}
    </section>
  );
}
