/**
 * WorkspaceSwitcher — the rail's compact Code/Work dropdown.
 * It keeps the familiar single-value selector while presenting each mode with
 * a short, useful description in a restrained menu inspired by modern IDEs.
 * How it fits: Sidebar places it; HubApp owns the selected mode; this component
 * owns only transient menu focus and sends the selected mode upstream.
 */
import { Icon } from '@astryxdesign/core/Icon';
import { useEffect, useRef, useState } from 'react';
import { CheckGlyph, ChevronDownGlyph } from '../shared/icons.js';

/** The two workspace modes. Kept as a string union so HubApp can route on it. */
export type WorkspaceMode = 'work' | 'code';

interface ModeOption {
  mode: WorkspaceMode;
  label: string;
  short: string;
  description: string;
}

const OPTIONS: readonly ModeOption[] = [
  { mode: 'work', label: 'exec work', short: 'work', description: 'Plan, learn, and explore' },
  { mode: 'code', label: 'exec code', short: 'code', description: 'Build, debug, and ship' },
];

export interface WorkspaceSwitcherProps {
  mode: WorkspaceMode;
  onChange: (mode: WorkspaceMode) => void;
}

/** Small single-value selector with complete pointer and keyboard behavior. */
export function WorkspaceSwitcher({ mode, onChange }: WorkspaceSwitcherProps): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const [highlighted, setHighlighted] = useState<WorkspaceMode>(mode);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Partial<Record<WorkspaceMode, HTMLButtonElement | null>>>({});
  const current = OPTIONS.find((option) => option.mode === mode) ?? OPTIONS[0]!;

  useEffect(() => {
    if (!isOpen) return undefined;
    const dismiss = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setIsOpen(false);
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) optionRefs.current[highlighted]?.focus();
  }, [highlighted, isOpen]);

  const openMenu = (initial = mode): void => {
    setHighlighted(initial);
    setIsOpen(true);
  };

  const closeMenu = (restoreFocus = false): void => {
    setIsOpen(false);
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
  };

  const selectMode = (nextMode: WorkspaceMode): void => {
    if (nextMode !== mode) onChange(nextMode);
    closeMenu(true);
  };

  const moveHighlight = (direction: 1 | -1): void => {
    const index = OPTIONS.findIndex((option) => option.mode === highlighted);
    const next = OPTIONS[(index + direction + OPTIONS.length) % OPTIONS.length];
    if (next) setHighlighted(next.mode);
  };

  const onTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    openMenu(event.key === 'ArrowDown' ? OPTIONS[0]!.mode : OPTIONS.at(-1)!.mode);
  };

  const onOptionKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveHighlight(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      setHighlighted(event.key === 'Home' ? OPTIONS[0]!.mode : OPTIONS.at(-1)!.mode);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu(true);
    } else if (event.key === 'Tab') {
      closeMenu();
    }
  };

  return (
    <div ref={rootRef} className="relative z-40 inline-flex">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls="workspace-mode-options"
        onClick={() => (isOpen ? closeMenu() : openMenu())}
        onKeyDown={onTriggerKeyDown}
        className={
          'group flex h-10 w-auto items-center gap-2 rounded-lg px-2 text-left outline-none ' +
          'transition-colors duration-(--duration-fast) ' +
          (isOpen ? 'text-foreground' : 'text-muted-foreground hover:text-foreground')
        }
      >
        <span
          className="min-w-0 truncate text-[13px] leading-tight text-foreground opacity-100 transition-opacity duration-(--duration-fast) group-hover:opacity-70 group-focus-visible:opacity-70"
          style={{ fontFamily: 'var(--font-pixel-family)', wordSpacing: '-0.4em' }}
        >
          {current.label}
        </span>
        <span
          aria-hidden="true"
          className={
            'flex text-inherit opacity-70 transition-[transform,opacity] duration-(--duration-fast) ' +
            'group-hover:opacity-100 group-focus-visible:opacity-100 ' +
            (isOpen ? 'rotate-180 opacity-100' : '')
          }
        >
          <Icon icon={ChevronDownGlyph} size="xsm" />
        </span>
      </button>

      {isOpen && (
        <div
          id="workspace-mode-options"
          role="listbox"
          aria-label="Workspace mode"
          aria-activedescendant={`workspace-mode-${highlighted}`}
          className={
            'workspace-mode-menu absolute left-0 top-[calc(100%+6px)] w-[220px] max-w-[70vw] overflow-hidden rounded-lg ' +
            'border border-border-strong bg-card/98 p-1 shadow-panel backdrop-blur-xl'
          }
        >
          {OPTIONS.map((option) => {
            const selected = option.mode === mode;
            return (
              <button
                key={option.mode}
                ref={(node) => { optionRefs.current[option.mode] = node; }}
                id={`workspace-mode-${option.mode}`}
                type="button"
                role="option"
                aria-selected={selected}
                tabIndex={highlighted === option.mode ? 0 : -1}
                onPointerMove={() => setHighlighted(option.mode)}
                onClick={() => selectMode(option.mode)}
                onKeyDown={onOptionKeyDown}
                className={
                  'flex min-h-[55px] w-full items-center gap-3 rounded-md px-2.5 py-1.5 text-left outline-none ' +
                  'transition-colors duration-(--duration-fast) ' +
                  (highlighted === option.mode
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground focus-visible:text-foreground')
                }
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium leading-5 text-inherit">
                    {option.short}
                  </span>
                  <span className="block truncate text-[11.5px] leading-4 text-muted-foreground">
                    {option.description}
                  </span>
                </span>
                <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                  {selected && <Icon icon={CheckGlyph} size="sm" color="primary" />}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
