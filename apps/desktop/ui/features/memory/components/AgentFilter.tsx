import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { CheckGlyph, ChevronDownGlyph } from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/HarnessIcon.js';

export const AGENT_FILTER_OPTIONS = [
  { value: 'all', label: 'All agents' },
  { value: 'claude_code', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'pi', label: 'Pi' },
  { value: 'opencode', label: 'OpenCode' },
  { value: 'antigravity', label: 'Antigravity' },
  { value: 'copilot', label: 'Copilot' },
  { value: 'cursor', label: 'Cursor' },
  { value: 'grok_build', label: 'Grok Build' },
  { value: 'hermes', label: 'Hermes' },
  { value: 'kimi_code', label: 'Kimi Code' },
  { value: 'prime_agent', label: 'Prime Agent' },
  { value: 'muse_code', label: 'Muse Code' },
  { value: 'omp', label: 'OMP' },
  { value: 'droid', label: 'Droid' },
  { value: 'mistral_vibe', label: 'Mistral Vibe' },
] as const;

export interface AgentFilterProps {
  value: string;
  onChange: (agent: string) => void;
}

/** The agent filter, built to look and behave exactly like the project switcher beside it. */
export function AgentFilter({ value, onChange }: AgentFilterProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();
  const selected = AGENT_FILTER_OPTIONS.find((option) => option.value === value) ?? AGENT_FILTER_OPTIONS[0];

  useEffect(() => {
    if (!open) return;
    listboxRef.current?.focus();
    const closeOnOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutside);
    return () => document.removeEventListener('pointerdown', closeOnOutside);
  }, [open]);

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };
  const choose = (next: string) => {
    onChange(next);
    close(true);
  };
  const openMenu = () => {
    setActiveIndex(Math.max(0, AGENT_FILTER_OPTIONS.findIndex((option) => option.value === value)));
    setOpen(true);
  };
  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const count = AGENT_FILTER_OPTIONS.length;
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((index) => (index + step + count) % count);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(AGENT_FILTER_OPTIONS[activeIndex]!.value);
    }
  };

  return (
    <div ref={rootRef} className="relative inline-flex shrink-0 items-center">
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Filter by agent: ${selected.label}`}
        title={selected.label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? close(false) : openMenu())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            openMenu();
          }
        }}
        className="flex h-7 shrink-0 min-w-0 max-w-56 items-center gap-1.5 rounded-sm border border-border bg-card px-2.5 type-button text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="max-w-36 truncate sm:max-w-48">{selected.label}</span>
        <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
      </button>
      {open && (
        <div onKeyDown={onMenuKeyDown} className="absolute right-0 top-full z-40 mt-1 w-56 max-w-[calc(100vw-2rem)] rounded-card border border-border-strong bg-card p-1.5 shadow-floating">
          <div
            ref={listboxRef}
            id={listboxId}
            role="listbox"
            aria-label="Agents"
            aria-activedescendant={`${listboxId}-option-${activeIndex}`}
            tabIndex={0}
            className="max-h-64 overflow-y-auto outline-none"
          >
            {AGENT_FILTER_OPTIONS.map((option, index) => (
              <div
                key={option.value}
                id={`${listboxId}-option-${index}`}
                role="option"
                aria-selected={option.value === value}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(option.value)}
                className={`flex min-h-7 cursor-pointer items-center justify-between gap-3 rounded-sm px-2 py-1 type-caption text-foreground ${index === activeIndex ? 'bg-muted' : 'interactive-surface'}`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {option.value !== 'all' && <HarnessIcon harnessId={option.value} label="" size="sm" />}
                  <span className="truncate">{option.label}</span>
                </span>
                {option.value === value && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
