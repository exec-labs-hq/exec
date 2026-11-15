import { useId, useState, type CSSProperties, type ReactNode } from 'react';

import type { UiValue } from '../model/types.js';
import { asRecord, display, isList, readProperty } from '../model/values.js';
import { useSetViewValue } from './actions-context.js';
import { numberOr, text, type Props } from './props.js';

const MAX_OPTIONS = 40;
const MAX_TEXT_INPUT = 500;
const FIELD = 'h-7 min-w-0 rounded-sm border border-border bg-transparent px-2 text-[12.5px] text-foreground outline-none transition-colors duration-(--duration-fast) placeholder:text-muted-foreground focus-visible:border-border-strong focus-visible:ring-2 focus-visible:ring-ring';

function Field({ label, id, aside, children }: { label: string; id?: string; aside?: ReactNode; children: ReactNode }): React.JSX.Element {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {(label || aside) && (
        <div className="flex items-baseline justify-between gap-3 text-[12px]">
          {label && <label htmlFor={id} className="min-w-0 truncate text-foreground">{label}</label>}
          {aside && <span className="shrink-0 tabular-nums text-muted-foreground">{aside}</span>}
        </div>
      )}
      {children}
    </div>
  );
}

export function Slider({ props }: { props: Props }): React.JSX.Element {
  const set = useSetViewValue();
  const id = useId();
  const name = text(props.bind);
  const min = numberOr(props.min, 0);
  const max = Math.max(min, numberOr(props.max, min + 1));
  const step = Math.max(numberOr(props.step, 1), 1e-9);
  const value = Math.min(max, Math.max(min, numberOr(props.value, min)));
  const shown = `${text(props.prefix)}${display(value)}${text(props.suffix)}`;
  return (
    <Field label={text(props.label)} id={id} aside={shown}>
      <input
        id={id} type="range" min={min} max={max} step={step} value={value} aria-valuetext={shown}
        onChange={(event) => set(name, Number(event.target.value))}
        className="exec-range w-full"
        style={{ '--range-fill': `${max === min ? 0 : ((value - min) / (max - min)) * 100}%` } as CSSProperties}
      />
    </Field>
  );
}

interface Option {
  value: string | number;
  label: string;
}

const optionsOf = (value: UiValue | undefined): Option[] => (isList(value) ? value : []).slice(0, MAX_OPTIONS).flatMap((entry) => {
  if (typeof entry === 'string' || typeof entry === 'number') return [{ value: entry, label: String(entry) }];
  const record = asRecord(entry);
  const optionValue = record ? readProperty(record, 'value') : null;
  if (typeof optionValue !== 'string' && typeof optionValue !== 'number') return [];
  return [{ value: optionValue, label: display(readProperty(record, 'label')) || String(optionValue) }];
});

export function Choice({ props }: { props: Props }): React.JSX.Element {
  const set = useSetViewValue();
  const name = text(props.bind);
  const multiple = props.multiple === true;
  const selected: UiValue[] = isList(props.value) ? props.value : [props.value ?? null];
  const toggle = (value: string | number): void => {
    if (!multiple) { set(name, value); return; }
    set(name, selected.includes(value) ? selected.filter((entry) => entry !== value) : [...selected, value]);
  };
  const label = text(props.label);
  return (
    <Field label={label}>
      <div role={multiple ? 'group' : 'radiogroup'} aria-label={label || undefined} className="flex flex-wrap gap-1.5">
        {optionsOf(props.options).map((option) => {
          const chosen = selected.includes(option.value);
          return (
            <button
              key={String(option.value)} type="button" role={multiple ? 'checkbox' : 'radio'} aria-checked={chosen}
              onClick={() => toggle(option.value)}
              className={`max-w-full truncate rounded-sm border px-2.5 py-1 text-[12.5px] transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${chosen ? 'border-primary/50 bg-primary/10 text-foreground' : 'border-border text-muted-foreground'}`}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </Field>
  );
}

export function Toggle({ props }: { props: Props }): React.JSX.Element {
  const set = useSetViewValue();
  const name = text(props.bind);
  const on = props.value === true;
  return (
    <div className="flex min-w-0 items-center justify-between gap-3 text-[12.5px]">
      <span className="min-w-0 truncate text-foreground">{text(props.label)}</span>
      <button
        type="button" role="switch" aria-checked={on} aria-label={text(props.label) || name} onClick={() => set(name, !on)}
        className={`relative h-4 w-7 shrink-0 rounded-pill transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${on ? 'bg-primary' : 'bg-accent'}`}
      >
        <span aria-hidden="true" className={`absolute left-0.5 top-0.5 size-3 rounded-pill bg-background transition-transform duration-(--duration-fast) ${on ? 'translate-x-3' : 'translate-x-0'}`} />
      </button>
    </div>
  );
}

export function TextField({ props }: { props: Props }): React.JSX.Element {
  const set = useSetViewValue();
  const id = useId();
  const name = text(props.bind);
  const numeric = props.type === 'number';
  const shown = display(props.value);
  // A number field keeps what is typed, so "-" or "1." can exist on the way to a number.
  const [draft, setDraft] = useState(shown);
  const [seen, setSeen] = useState(props.value);
  if (seen !== props.value) {
    setSeen(props.value);
    if (!numeric || draft.trim() === '' || Number(draft) !== props.value) setDraft(shown);
  }
  const change = (raw: string): void => {
    const bounded = raw.slice(0, MAX_TEXT_INPUT);
    setDraft(bounded);
    if (!numeric) { set(name, bounded); return; }
    const parsed = Number(bounded);
    if (bounded.trim() !== '' && Number.isFinite(parsed)) set(name, parsed);
  };
  return (
    <Field label={text(props.label)} id={id}>
      <input
        id={id} className={FIELD} type={numeric ? 'number' : 'text'} value={numeric ? draft : shown} placeholder={text(props.placeholder) || undefined}
        min={typeof props.min === 'number' ? props.min : undefined} max={typeof props.max === 'number' ? props.max : undefined}
        onChange={(event) => change(event.target.value)} maxLength={numeric ? undefined : MAX_TEXT_INPUT}
      />
    </Field>
  );
}
