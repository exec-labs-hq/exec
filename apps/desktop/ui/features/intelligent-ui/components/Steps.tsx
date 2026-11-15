import type { UiValue } from '../model/types.js';
import { asRecord, isList, readProperty } from '../model/values.js';
import { InlineText } from './InlineText.js';
import { text, type Props } from './props.js';

export const MAX_EXPLAIN_ITEMS = 16;

/** An entry is a bare value, which is its first field, or an object with the named fields. */
export function readItemFields(item: UiValue, names: readonly string[]): string[] {
  const record = asRecord(item);
  return names.map((name, position) => text(record ? readProperty(record, name) : position === 0 ? item : null));
}

const STEP_BADGE = {
  idle: 'bg-muted text-foreground',
  done: 'bg-success/10 text-success',
  active: 'bg-primary text-primary-foreground',
  next: 'bg-muted text-muted-foreground',
} as const;

/** A numbered list. With `active`, earlier steps read as done and later ones fade, so a walk-through can move along it. */
export function Steps({ props }: { props: Props }): React.JSX.Element {
  const items = (isList(props.items) ? props.items : []).slice(0, MAX_EXPLAIN_ITEMS);
  const active = typeof props.active === 'number' ? Math.round(props.active) : null;
  return (
    <ol className="flex min-w-0 flex-col gap-2">
      {items.map((item, index) => {
        const [title = '', detail = ''] = readItemFields(item, ['title', 'text']);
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
