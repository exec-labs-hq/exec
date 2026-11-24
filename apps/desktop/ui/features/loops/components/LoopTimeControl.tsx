import { useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { ChevronDownGlyph } from '../../../components/icons/index.js';
import { formatLocalTime, parseLocalTime } from '../model/schedule-preview.js';
import { AnchoredPopover } from './LoopAnchoredPopover.js';

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const MINUTES = Array.from({ length: 12 }, (_, index) => index * 5);
const ROW_HEIGHT = 28;

export function LoopTimeControl({ value, onChange, onCloseComplete }: { value: string; onChange: (value: string) => void; onCloseComplete?: () => void }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const parts = parseLocalTime(value) ?? { hours: 9, minutes: 0 };
  const close = (): void => { setOpen(false); onCloseComplete?.(); };
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Time, currently ${value}`}
        className="flex h-7 items-center gap-2 rounded-sm border border-border bg-background px-2.5 text-[11.5px] tabular-nums text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:border-border-strong"
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(event) => {
          if (!open || event.key !== 'Escape') return;
          event.preventDefault();
          close();
        }}
      >
        <span>{formatLocalTime(parts.hours, parts.minutes)}</span>
        <span className="text-muted-foreground"><Icon icon={ChevronDownGlyph} size="xsm" color="inherit" /></span>
      </button>
      <AnchoredPopover open={open} anchor={anchor} label="Choose a time" width={188} onClose={close}>
        <div className="flex h-[196px]">
          <TimeColumn label="Hour" values={HOURS} selected={parts.hours} onSelect={(hours) => onChange(formatLocalTime(hours, parts.minutes))} />
          <div className="w-px bg-border" />
          <TimeColumn label="Minute" values={MINUTES} selected={parts.minutes} onSelect={(minutes) => onChange(formatLocalTime(parts.hours, minutes))} />
        </div>
        <div className="flex items-center justify-between border-t border-border px-2.5 py-1.5">
          <span className="text-[11.5px] text-muted-foreground">24-hour</span>
          <button type="button" className="rounded-sm px-1.5 py-0.5 text-[11.5px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground" onClick={close}>Done</button>
        </div>
      </AnchoredPopover>
    </>
  );
}

function TimeColumn({ label, values, selected, onSelect }: { label: string; values: number[]; selected: number; onSelect: (value: number) => void }): React.JSX.Element {
  const column = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = column.current;
    if (!node) return;
    const index = values.indexOf(selected);
    if (index < 0) return;
    node.scrollTop = Math.max(0, index * ROW_HEIGHT - node.clientHeight / 2 + ROW_HEIGHT / 2);
    // Only on mount: re-running on selection would fight a person scrolling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div ref={column} className="flex-1 overflow-y-auto p-1" role="listbox" aria-label={label}>
      {values.map((entry) => {
        const isSelected = entry === selected;
        return <button key={entry} type="button" role="option" aria-selected={isSelected} className={`flex h-7 w-full items-center justify-center rounded-sm text-[12.5px] tabular-nums outline-none transition-colors duration-(--duration-fast) ${isSelected ? 'bg-accent text-foreground' : 'text-muted-foreground interactive-surface hover:text-foreground'}`} onClick={() => onSelect(entry)}>{String(entry).padStart(2, '0')}</button>;
      })}
    </div>
  );
}
