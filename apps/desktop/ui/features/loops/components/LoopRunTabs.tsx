import { useRef } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';

export interface LoopRunTab<Id extends string> {
  id: Id;
  label: string;
  icon: IconType;
  /** Shown as a badge when above zero. */
  count?: number;
  /** Paints the badge as a warning, for views that hold work waiting on the person. */
  urgent?: boolean;
}

/** Underlined view switcher, the same bar Memory uses for Memory, Preview and Trajectories. */
export function LoopRunTabs<Id extends string>({
  label,
  tabs,
  active,
  panelId,
  onChange,
}: {
  label: string;
  tabs: readonly LoopRunTab<Id>[];
  active: Id;
  panelId: string;
  onChange: (id: Id) => void;
}): React.JSX.Element {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const move = (event: React.KeyboardEvent, index: number): void => {
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length
        : event.key === 'Home' ? 0
          : event.key === 'End' ? tabs.length - 1
            : -1;
    const target = tabs[next];
    if (!target) return;
    event.preventDefault();
    onChange(target.id);
    refs.current[next]?.focus();
  };

  return (
    <div className="w-full overflow-x-auto">
      <div role="tablist" aria-label={label} className="flex w-max min-w-full items-center gap-6 border-b border-border">
        {tabs.map((tab, index) => {
          const selected = tab.id === active;
          return (
            <button
              key={tab.id}
              ref={(element) => { refs.current[index] = element; }}
              type="button"
              role="tab"
              id={`${panelId}-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(tab.id)}
              onKeyDown={(event) => move(event, index)}
              className={`-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-1 pb-3 pt-1 text-sm font-medium outline-none transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-ring ${
                selected ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              <Icon icon={tab.icon} size="xsm" color="inherit" />
              <span>{tab.label}</span>
              {tab.count ? (
                <span className={`inline-flex min-w-4 items-center justify-center rounded-pill px-1 py-0.5 type-micro font-medium leading-none tabular-nums ${
                  tab.urgent ? 'bg-warning/15 text-warning' : 'bg-muted text-muted-foreground'
                }`}>
                  {tab.count > 99 ? '99+' : tab.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
