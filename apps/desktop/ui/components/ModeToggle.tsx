import { useRef } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

export interface ModeToggleItem<Value extends string> {
  value: Value;
  label: string;
  accessibleLabel?: string;
  glyph: IconType;
}

/** Compact mode switch with one thumb that glides beneath every option. */
export function ModeToggle<Value extends string>({
  ariaLabel,
  value,
  items,
  onChange,
  disabled = false,
  preserveFocus = false,
  className = '',
  showLabels = false,
}: {
  ariaLabel: string;
  value: Value;
  items: ReadonlyArray<ModeToggleItem<Value>>;
  onChange: (value: Value) => void;
  disabled?: boolean;
  preserveFocus?: boolean;
  className?: string;
  showLabels?: boolean;
}): React.JSX.Element {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const selectedIndex = Math.max(0, items.findIndex((item) => item.value === value));
  const threeItems = items.length === 3;
  const radius = showLabels ? 'rounded-compact-control' : 'rounded-pill';
  const thumbPosition = selectedIndex === 0
    ? ''
    : selectedIndex === 1
      ? 'translate-x-full'
      : 'translate-x-[200%]';

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={`relative grid h-7 shrink-0 place-items-center ${radius} border border-border bg-muted/50 p-0.5 shadow-inset-hairline ${
        threeItems ? 'grid-cols-3' : 'grid-cols-2'
      } ${className}`}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-y-0.5 left-0.5 ${radius} bg-accent shadow-inset-hairline ring-1 ring-inset ring-border-strong transition-transform duration-(--duration-dock) ease-emphasized ${
          threeItems ? 'w-[calc((100%-4px)/3)]' : 'w-[calc((100%-4px)/2)]'
        } ${thumbPosition}`}
      />
      {items.map((item, index) => (
        <Tooltip key={item.value} content={item.label} hasHoverIndication={false}>
          <button
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-label={item.accessibleLabel ?? item.label}
            aria-checked={value === item.value}
            disabled={disabled}
            tabIndex={value === item.value ? 0 : -1}
            onMouseDown={preserveFocus ? (event) => event.preventDefault() : undefined}
            onClick={() => onChange(item.value)}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
              event.preventDefault();
              const step = event.key === 'ArrowLeft' ? items.length - 1 : 1;
              const nextIndex = (index + step) % items.length;
              const next = items[nextIndex];
              if (!next) return;
              onChange(next.value);
              buttons.current[nextIndex]?.focus();
            }}
            className={`relative z-10 flex items-center justify-center gap-1 h-6 w-full min-w-0 place-items-center ${radius} p-0 leading-none outline-none transition-colors duration-(--duration-segment) focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-40 ${
              value === item.value
                ? 'text-foreground'
                : 'text-muted-foreground interactive-surface hover:text-foreground'
            }`}
          >
            <Icon icon={item.glyph} size="xsm" color="inherit" />
            {showLabels && <span className="type-button">{item.label}</span>}
          </button>
        </Tooltip>
      ))}
    </div>
  );
}
