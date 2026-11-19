import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { CheckGlyph, ChevronDownGlyph } from '../../../../components/icons/index.js';

/** Compact 24px full-width IDE selector matching Action button geometry and accessible option contracts. */
export function CompactSelect<Value extends string>({
  ariaLabel,
  value,
  options,
  disabled = false,
  onChange,
}: {
  ariaLabel: string;
  value: Value;
  options: ReadonlyArray<{ value: Value; label: string }>;
  disabled?: boolean;
  onChange: (value: Value) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const current = options.find((item) => item.value === value) ?? options[0];

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };
  // Opening moves focus onto the selected option so keyboard users can act at once.
  useEffect(() => {
    if (!open) return;
    const options = containerRef.current?.querySelectorAll<HTMLElement>('[role="option"]');
    const selected = containerRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    (selected ?? options?.[0])?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (event.target instanceof Node && !containerRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close(true);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  return (
    <div
      ref={containerRef}
      className="relative w-full"
      onBlur={(event) => {
        // WebKit gives a clicked button no focus (relatedTarget is null), so only
        // a real move to another control closes the list.
        if (open && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node))
          setOpen(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        className="flex h-6 w-full cursor-pointer items-center justify-between gap-1.5 rounded-compact-control border border-border bg-background px-2 text-xs text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45"
      >
        <span className="truncate">{current?.label ?? ''}</span>
        <span className="shrink-0 text-muted-foreground">
          <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
        </span>
      </button>
      {open && (
        <div
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          onKeyDown={(event) => {
            const items = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]'),
            );
            const index = items.indexOf(document.activeElement as HTMLElement);
            const target =
              event.key === 'ArrowDown'
                ? items[(index + 1) % items.length]
                : event.key === 'ArrowUp'
                  ? items[(index - 1 + items.length) % items.length]
                  : event.key === 'Home'
                    ? items[0]
                    : event.key === 'End'
                      ? items.at(-1)
                      : undefined;
            if (!target) return;
            event.preventDefault();
            target.focus();
          }}
          className="absolute left-0 right-0 z-30 mt-1 flex flex-col gap-0.5 rounded-compact-control border border-border-strong bg-floating-panel p-1 shadow-floating"
        >
          {options.map((option) => {
            const selected = option.value === value;
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={selected}
                tabIndex={-1}
                onClick={() => {
                  onChange(option.value);
                  close(true);
                }}
                className={`flex h-6 w-full cursor-pointer items-center justify-between gap-2 rounded-compact-control px-2 text-left text-xs outline-none transition-colors duration-(--duration-fast) focus-visible:ring-1 focus-visible:ring-ring ${
                  selected
                    ? 'bg-accent font-medium text-foreground'
                    : 'text-foreground/90 interactive-surface'
                }`}
              >
                <span className="truncate">{option.label}</span>
                {selected && <Icon icon={CheckGlyph} size="xsm" color="primary" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
