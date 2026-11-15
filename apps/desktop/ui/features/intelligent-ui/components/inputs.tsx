import { useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';

import type { UiValue } from '../model/types.js';
import { asRecord, display, isList, readProperty } from '../model/values.js';
import { useSetViewValue } from './actions-context.js';
import { numberOr, text, type Props } from './props.js';

const MAX_OPTIONS = 40;
const MAX_TEXT_INPUT = 500;
const FIELD = 'h-7 min-w-0 rounded-sm border border-border bg-transparent px-2 text-[12.5px] text-foreground outline-none transition-colors duration-(--duration-fast) placeholder:text-muted-foreground focus-visible:border-border-strong focus-visible:ring-2 focus-visible:ring-ring';

function Field({ label, id, labelId, aside, children }: { label: string; id?: string; labelId?: string; aside?: ReactNode; children: ReactNode }): React.JSX.Element {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {(label || aside) && (
        <div className="flex items-baseline justify-between gap-3 text-[12px]">
          {label && (id
            ? <label htmlFor={id} className="min-w-0 truncate text-foreground">{label}</label>
            : <span id={labelId} className="min-w-0 truncate text-foreground">{label}</span>)}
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
  const label = text(props.label);
  return (
    <Field label={label} id={id} aside={shown}>
      <input
        id={id} type="range" min={min} max={max} step={step} value={value} aria-label={label ? undefined : name} aria-valuetext={shown}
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
  const labelId = useId();
  const groupRef = useRef<HTMLDivElement>(null);
  const name = text(props.bind);
  const multiple = props.multiple === true;
  const options = optionsOf(props.options);
  const selected: UiValue[] = isList(props.value) ? props.value : [props.value ?? null];
  const activeIndex = Math.max(0, options.findIndex((option) => selected.includes(option.value)));
  const toggle = (value: string | number): void => {
    if (!multiple) { set(name, value); return; }
    set(name, selected.includes(value) ? selected.filter((entry) => entry !== value) : [...selected, value]);
  };
  const onRadioKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (multiple || options.length === 0) return;
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const nextIndex = (index + step + options.length) % options.length;
    set(name, options[nextIndex]!.value);
    groupRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[nextIndex]?.focus();
  };
  const label = text(props.label);
  return (
    <Field label={label} labelId={labelId}>
      <div
        ref={groupRef} role={multiple ? 'group' : 'radiogroup'}
        aria-labelledby={label ? labelId : undefined} aria-label={label ? undefined : name}
        className="flex flex-wrap gap-1.5"
      >
        {options.map((option, index) => {
          const chosen = selected.includes(option.value);
          return (
            <button
              key={String(option.value)} type="button" role={multiple ? 'checkbox' : 'radio'} aria-checked={chosen}
              tabIndex={multiple || index === activeIndex ? 0 : -1}
              onClick={() => toggle(option.value)} onKeyDown={(event) => onRadioKeyDown(event, index)}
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
  const id = useId();
  const name = text(props.bind);
  const label = text(props.label);
  const on = props.value === true;
  return (
    <div className="flex min-w-0 items-center justify-between gap-3 text-[12.5px]">
      {label && <label htmlFor={id} className="min-w-0 cursor-pointer truncate text-foreground">{label}</label>}
      <button
        id={id} type="button" role="switch" aria-checked={on} aria-label={label || name} onClick={() => set(name, !on)}
        className={`relative h-4 w-7 shrink-0 rounded-pill border transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${on ? 'border-transparent bg-primary' : 'border-border-strong bg-accent'}`}
      >
        <span aria-hidden="true" className={`absolute left-0.5 top-px size-3 rounded-pill bg-background transition-transform duration-(--duration-fast) ${on ? 'translate-x-3' : 'translate-x-0'}`} />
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
  const label = text(props.label);
  return (
    <Field label={label} id={id}>
      <input
        id={id} className={FIELD} type={numeric ? 'number' : 'text'} value={numeric ? draft : shown}
        aria-label={label ? undefined : name} placeholder={text(props.placeholder) || undefined}
        min={typeof props.min === 'number' ? props.min : undefined} max={typeof props.max === 'number' ? props.max : undefined}
        onChange={(event) => change(event.target.value)} maxLength={numeric ? undefined : MAX_TEXT_INPUT}
      />
    </Field>
  );
}
