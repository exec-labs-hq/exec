import type { KeyboardEvent } from 'react';

export type SourceControlTab = 'changes' | 'pullRequest' | 'history';

const TABS: ReadonlyArray<{ id: SourceControlTab; label: string }> = [
  { id: 'changes', label: 'Changes' },
  { id: 'pullRequest', label: 'Pull request' },
  { id: 'history', label: 'History' },
];

export const tabId = (scope: string, id: SourceControlTab): string => `${scope}-tab-${id}`;
export const panelId = (scope: string, id: SourceControlTab): string => `${scope}-panel-${id}`;

/** Roving-focus tablist: arrow keys, Home and End move selection like a native control. */
export function SourceControlTabs({
  scope,
  selected,
  changeCount,
  onSelect,
}: {
  scope: string;
  selected: SourceControlTab;
  changeCount: number;
  onSelect: (tab: SourceControlTab) => void;
}): React.JSX.Element {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = TABS.findIndex((item) => item.id === selected);
    const next =
      event.key === 'ArrowRight'
        ? TABS[(index + 1) % TABS.length]
        : event.key === 'ArrowLeft'
          ? TABS[(index - 1 + TABS.length) % TABS.length]
          : event.key === 'Home'
            ? TABS[0]
            : event.key === 'End'
              ? TABS.at(-1)
              : undefined;
    if (!next) return;
    event.preventDefault();
    onSelect(next.id);
    document.getElementById(tabId(scope, next.id))?.focus();
  };
  return (
    <div className="shrink-0 border-b border-border px-2.5 pb-1.5">
      <div
        role="tablist"
        aria-label="Source control views"
        onKeyDown={onKeyDown}
        className="flex h-6 items-center gap-0.5 rounded-compact-control border border-border/60 bg-muted/50 p-0.5"
      >
        {TABS.map((item) => {
          const active = selected === item.id;
          return (
            <button
              key={item.id}
              id={tabId(scope, item.id)}
              type="button"
              role="tab"
              aria-label={item.id === 'changes' && changeCount > 0 ? `${item.label} (${changeCount})` : item.label}
              aria-selected={active}
              aria-controls={panelId(scope, item.id)}
              tabIndex={active ? 0 : -1}
              onClick={() => onSelect(item.id)}
              className={`flex h-5 min-w-0 flex-auto cursor-pointer items-center justify-center gap-1 rounded-compact-control px-1 text-xs font-medium outline-none transition-colors duration-(--duration-fast) focus-visible:ring-1 focus-visible:ring-ring ${
                active
                  ? 'bg-background text-foreground shadow-inset-hairline'
                  : 'text-muted-foreground interactive-surface hover:text-foreground'
              }`}
            >
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
