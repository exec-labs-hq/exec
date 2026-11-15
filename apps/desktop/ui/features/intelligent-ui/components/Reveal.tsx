import { useEffect, useRef, useState, type ReactNode } from 'react';

import { peekViewState, readViewState, writeViewState } from '../model/state-store.js';
import { useBlock } from './block-context.js';
import { InlineText } from './InlineText.js';
import { text, type Props } from './props.js';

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
