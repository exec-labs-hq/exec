import { useState, type ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import {
  ChevronDownGlyph,
  ChevronRightGlyph,
  FolderGlyph,
  MemoryGlyph,
} from '../../../components/icons/index.js';

export interface MemoryCollapsibleProjectGroupProps {
  name: string;
  count: number;
  isGlobal?: boolean;
  children: ReactNode;
}

export function MemoryCollapsibleProjectGroup({
  name,
  count,
  isGlobal = false,
  children,
}: MemoryCollapsibleProjectGroupProps): React.JSX.Element {
  const [collapsed, setCollapsed] = useState(false);

  return (
    <section className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={!collapsed}
        aria-label={`Toggle ${name}`}
        onClick={() => setCollapsed((current) => !current)}
        className="group flex w-full cursor-pointer items-center justify-between gap-3 rounded-sm px-1 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span
            data-toggle-icon
            className="flex size-6 shrink-0 items-center justify-center rounded-sm border border-border/60 bg-muted/60 text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:border-border hover:bg-accent hover:text-foreground group-hover:border-border group-hover:bg-accent group-hover:text-foreground"
          >
            <Icon
              icon={collapsed ? ChevronRightGlyph : ChevronDownGlyph}
              size="xsm"
              color="inherit"
            />
          </span>
          <span className="flex size-6 shrink-0 items-center justify-center rounded-sm border border-border/60 bg-muted/60 text-muted-foreground">
            <Icon icon={isGlobal ? MemoryGlyph : FolderGlyph} size="xsm" color="inherit" />
          </span>
          <h2 className="truncate type-caption font-semibold text-foreground">
            {name}
          </h2>
        </span>
        <span className="inline-flex min-w-5 shrink-0 items-center justify-center rounded-pill bg-muted px-2 py-0.5 tabular-nums type-hint normal-case tracking-normal text-muted-foreground">
          {count}
        </span>
      </button>

      {!collapsed && (
        <div className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-rows">
          {children}
        </div>
      )}
    </section>
  );
}
