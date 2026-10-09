import { useLayoutEffect, useRef } from 'react';
import type { TurnActivityLog } from '../../transcript/model/turn-activity.js';
import { ComposerOperationStep } from './ComposerOperationStep.js';

/** About four rows are visible at once; the rest scroll, following new work until the person scrolls away. */
export function ComposerOperationSteps({ log, working }: { log: TurnActivityLog; working: boolean }) {
  const list = useRef<HTMLUListElement>(null);
  const followsTail = useRef(true);
  useLayoutEffect(() => {
    const element = list.current;
    if (working && element && followsTail.current) element.scrollTop = element.scrollHeight;
  }, [log.items.length, working]);
  if (!log.items.length && log.omitted === 0) return null;
  return <ul ref={list} aria-label="Tool activity" tabIndex={0}
    onScroll={(event) => {
      const element = event.currentTarget;
      followsTail.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
    }}
    className="m-1.5 flex max-h-[7.5rem] flex-col overflow-y-auto overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-ring">
    {log.omitted > 0 && <li className="px-1 py-1 type-micro text-muted-foreground">
      {log.omitted === 1 ? '1 earlier step is not kept.' : `${log.omitted} earlier steps are not kept.`}
    </li>}
    {log.items.map((item) => <li key={item.id} className="min-w-0 shrink-0"><ComposerOperationStep item={item} /></li>)}
  </ul>;
}
