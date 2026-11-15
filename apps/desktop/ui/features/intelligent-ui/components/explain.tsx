import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowRight } from 'lucide-react';

import { peekViewState, readViewState, writeViewState } from '../model/state-store.js';
import { useBlock } from './block-context.js';
import type { UiValue } from '../model/types.js';
import { asRecord, isList, readProperty } from '../model/values.js';
import { InlineText } from './InlineText.js';
import { TONE_TEXT, text, tone, type Props } from './props.js';

const MAX_ITEMS = 16;

/** An entry is a bare value, which is its first field, or an object with the named fields. */
function entry(item: UiValue, names: readonly string[]): string[] {
  const record = asRecord(item);
  return names.map((name, position) => text(record ? readProperty(record, name) : position === 0 ? item : null));
}

const STEP_BADGE = {
  idle: 'bg-muted text-foreground', done: 'bg-success/10 text-success',
  active: 'bg-primary text-primary-foreground', next: 'bg-muted text-muted-foreground',
} as const;

/** A numbered list. With `active`, earlier steps read as done and later ones fade, so a walk-through can move along it. */
export function Steps({ props }: { props: Props }): React.JSX.Element {
  const items = (isList(props.items) ? props.items : []).slice(0, MAX_ITEMS);
  const active = typeof props.active === 'number' ? Math.round(props.active) : null;
  return (
    <ol className="flex min-w-0 flex-col gap-2">
      {items.map((item, index) => {
        const [title = '', detail = ''] = entry(item, ['title', 'text']);
        const state = active === null ? 'idle' : index + 1 < active ? 'done' : index + 1 === active ? 'active' : 'next';
        return (
          <li key={index} aria-current={state === 'active' ? 'step' : undefined} className="flex min-w-0 items-start gap-2.5">
            <span className={`mt-px flex size-5 shrink-0 items-center justify-center rounded-pill text-[11px] font-medium tabular-nums ${STEP_BADGE[state]}`}>{index + 1}</span>
            <span className={`flex min-w-0 flex-col gap-0.5 text-[13px] [overflow-wrap:anywhere] ${state === 'next' ? 'text-muted-foreground' : 'text-foreground'}`}>
              <span className="font-medium"><InlineText value={title} /></span>
              {detail && <span className="text-[12.5px] text-muted-foreground"><InlineText value={detail} /></span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Boxes joined by arrows, for a sequence or a pipeline. Wraps rather than scrolls. */
export function Flow({ props }: { props: Props }): React.JSX.Element {
  const items = (isList(props.items) ? props.items : []).slice(0, MAX_ITEMS);
  const column = props.direction === 'column';
  const Arrow = column ? ArrowDown : ArrowRight;
  return (
    <ol className={`flex min-w-0 gap-1.5 ${column ? 'w-fit max-w-full flex-col items-stretch' : 'flex-wrap items-stretch'}`}>
      {items.map((item, index) => {
        const [label = '', detail = '', itemTone = ''] = entry(item, ['label', 'detail', 'tone']);
        return (
          <li key={index} className={`flex items-center gap-1.5 ${column ? 'flex-col items-stretch' : ''}`}>
            <div className="flex min-w-0 max-w-56 flex-col gap-0.5 rounded-card border border-border bg-card px-2.5 py-1.5">
              <span className={`text-[12.5px] font-medium [overflow-wrap:anywhere] ${TONE_TEXT[tone(itemTone)]}`}><InlineText value={label} /></span>
              {detail && <span className="text-[11.5px] text-muted-foreground [overflow-wrap:anywhere]"><InlineText value={detail} /></span>}
            </div>
            {index < items.length - 1 && <Arrow aria-hidden="true" className="size-3.5 shrink-0 self-center text-muted-foreground" />}
          </li>
        );
      })}
    </ol>
  );
}

/** A question first and its answer on request, so the person guesses before they are told. */
export function Reveal({ id = '', props, children }: { id?: string; props: Props; children: ReactNode }): React.JSX.Element {
  const { stateKey } = useBlock();
  const revealKey = `\0reveal:${id}`;
  const [entry, setEntry] = useState<{ key: string | null; open: boolean }>(() => ({
    key: stateKey,
    open: stateKey ? readViewState(stateKey)[revealKey] === true : false,
  }));
  const open = entry.key === stateKey ? entry.open : (stateKey ? peekViewState(stateKey)[revealKey] === true : false);
  const answerRef = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef(false);
  useEffect(() => {
    if (open && focusOnOpen.current) {
      focusOnOpen.current = false;
      answerRef.current?.focus();
    }
  }, [open]);
  const label = text(props.label) || 'Show answer';
  const reveal = (): void => {
    focusOnOpen.current = true;
    setEntry({ key: stateKey, open: true });
    if (stateKey) writeViewState(stateKey, { ...peekViewState(stateKey), [revealKey]: true });
  };
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-card border border-dashed border-border-strong p-3">
      <p className="text-transcript font-medium text-foreground [overflow-wrap:anywhere]"><InlineText value={text(props.prompt)} /></p>
      {open ? <div ref={answerRef} tabIndex={-1} className="flex min-w-0 flex-col gap-2 outline-none">{children}</div> : (
        <button type="button" onClick={reveal} className="inline-flex h-7 w-fit items-center rounded-sm border border-border px-3 type-button text-foreground interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{label}</button>
      )}
    </div>
  );
}
