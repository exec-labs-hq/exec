import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { useRef } from 'react';

import { DocumentGlyph, InfoGlyph, ReviewGlyph } from '../../../components/icons/index.js';
import { OVERVIEW_TAB, REVIEWS_TAB, type PlanTab } from '../model/plan-presentation.js';

export const PLAN_PANEL_ID = 'plan-tabpanel';

function tabIcon(id: string): IconType {
  if (id === OVERVIEW_TAB) return InfoGlyph;
  if (id === REVIEWS_TAB) return ReviewGlyph;
  return DocumentGlyph;
}

/**
 * The plan drawer's section tabs, in one row under the title: Overview, each
 * plan file, then Reviews with its open-findings count. Arrow keys, Home, and
 * End move between tabs and focus follows.
 */
export function PlanDrawerNav({
  tabs,
  active,
  onSelect,
}: {
  tabs: readonly PlanTab[];
  active: string;
  onSelect: (id: string) => void;
}): React.JSX.Element {
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const select = (id: string): void => {
    onSelect(id);
    refs.current.get(id)?.focus();
  };
  const onKeyDown = (event: React.KeyboardEvent): void => {
    const index = Math.max(0, tabs.findIndex((entry) => entry.id === active));
    const last = tabs.length - 1;
    const target = {
      ArrowDown: (index + 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length,
      ArrowUp: (index - 1 + tabs.length) % tabs.length,
      ArrowLeft: (index - 1 + tabs.length) % tabs.length,
      Home: 0,
      End: last,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    select(tabs[target]!.id);
  };

  return (
    <div
      role="tablist"
      aria-orientation="horizontal"
      aria-label="Plan sections"
      onKeyDown={onKeyDown}
      className="kanban-scroller flex shrink-0 gap-1 overflow-x-auto border-b border-border px-4"
    >
      {tabs.map((entry) => {
        const selected = entry.id === active;
        return (
          <button
            key={entry.id}
            ref={(node) => { if (node) refs.current.set(entry.id, node); else refs.current.delete(entry.id); }}
            type="button"
            role="tab"
            id={`plan-tab-${entry.id}`}
            aria-selected={selected}
            aria-controls={PLAN_PANEL_ID}
            tabIndex={selected ? 0 : -1}
            title={entry.hint ?? undefined}
            onClick={() => onSelect(entry.id)}
            // The underline marks the selected tab. Hover and keyboard focus
            // tint the label's own pill, so focus is visible without a ring
            // boxing the whole tab.
            className={
              'group -mb-px flex shrink-0 cursor-pointer border-b-2 py-1 outline-none '
              + (selected ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground interactive-surface hover:text-foreground')
            }
          >
            <span className="flex items-center gap-1.5 rounded-compact-control px-2 py-1 text-[12.5px] font-medium transition-colors duration-(--duration-fast) group-hover:bg-muted/60 group-focus-visible:bg-muted group-focus-visible:text-foreground">
              <Icon icon={tabIcon(entry.id)} size="xsm" color="inherit" />
              <span className="whitespace-nowrap">{entry.label}</span>
              {entry.count !== null && (
                <span
                  aria-label={`${entry.count} open`}
                  className="flex h-4 min-w-[16px] items-center justify-center rounded-pill bg-primary px-1 text-[10px] font-medium tabular-nums text-primary-foreground"
                >
                  {entry.count}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
