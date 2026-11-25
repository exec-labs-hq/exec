import type { ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { ParamDef, ParamValue } from 'exec-video/model';
import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import { INSPECTOR_FIELD } from './inspector-classes.js';

export interface MotionParamFieldProps {
  readonly id: string;
  readonly def: ParamDef;
  readonly value: ParamValue | undefined;
  readonly imageAssets: readonly TimelineAssetItem[];
  readonly brandColors: Readonly<Record<string, string>>;
  readonly fontFamilies: readonly string[];
  readonly onChange: (key: string, value: ParamValue) => void;
}

const INPUT_CLASS = `${INSPECTOR_FIELD} h-7 w-full`;

function SelectField({ id, paramKey, ariaLabel, value, onChange, className = 'w-full', children }: {
  readonly id?: string | undefined;
  readonly paramKey?: string | undefined;
  readonly ariaLabel: string;
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className={`relative min-w-0 ${className}`}>
      <select id={id} data-param-input={paramKey} aria-label={ariaLabel} value={value}
        onChange={(ev) => onChange(ev.currentTarget.value)} className={`${INPUT_CLASS} appearance-none pr-6`}>
        {children}
      </select>
      <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-1.5 inline-flex -translate-y-1/2 text-muted-foreground">
        <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
      </span>
    </div>
  );
}

export function MotionParamField({
  id,
  def,
  value,
  imageAssets,
  brandColors,
  fontFamilies,
  onChange,
}: MotionParamFieldProps) {
  const strVal = String(value ?? def.default ?? '');
  if (def.type === 'bool') {
    const checked = Boolean(value ?? def.default);
    return (
      <button
        id={id}
        type="button"
        role="switch"
        data-param-input={def.key}
        aria-label={def.label}
        aria-checked={checked}
        onClick={() => onChange(def.key, !checked)}
        className="inline-flex h-6 cursor-pointer items-center gap-1.5 justify-self-end rounded-compact-control px-1.5 text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span
          aria-hidden="true"
          className={`inline-flex h-4 w-7 shrink-0 items-center rounded-pill border p-0.5 transition-colors duration-(--duration-fast) ${
            checked ? 'justify-end border-primary bg-primary' : 'justify-start border-border-strong bg-muted'
          }`}
        >
          <span className={`size-2.5 rounded-pill ${checked ? 'bg-primary-foreground' : 'bg-muted-foreground'}`} />
        </span>
        <span className={checked ? 'font-medium text-foreground' : undefined}>{checked ? 'On' : 'Off'}</span>
      </button>
    );
  }
  if (def.type === 'enum') {
    return (
      <SelectField id={id} paramKey={def.key} ariaLabel={def.label} value={strVal} onChange={(next) => onChange(def.key, next)}>
        {(def.options ?? []).map((opt) => <option key={opt} value={opt}>{opt}</option>)}
      </SelectField>
    );
  }
  if (def.type === 'number') {
    const numVal = typeof value === 'number' ? value : Number(def.default ?? 0);
    const step = def.max !== undefined && def.max - (def.min ?? 0) <= 4 ? 0.05 : 1;
    return (
      <input id={id} type="number" data-param-input={def.key} aria-label={def.label} min={def.min} max={def.max} step={step} value={String(numVal)}
        onChange={(ev) => {
          const parsed = Number(ev.currentTarget.value);
          if (Number.isFinite(parsed)) onChange(def.key, Math.max(def.min ?? -Infinity, Math.min(def.max ?? Infinity, parsed)));
        }}
        className={`${INPUT_CLASS} text-right tabular-nums`} />
    );
  }
  if (def.type === 'color') {
    const colorEntries = Object.entries(brandColors);
    return (
      <div className="relative flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden="true"
          style={{ backgroundColor: strVal }}
          className="pointer-events-none absolute left-2 size-3.5 rounded-compact-control border border-border-strong"
        />
        <input
          id={id}
          type="text"
          spellCheck={false}
          data-param-input={def.key}
          aria-label={def.label}
          value={strVal}
          onChange={(ev) => onChange(def.key, ev.currentTarget.value)}
          className={`${INPUT_CLASS} pl-7 font-mono tabular-nums`}
        />
        {colorEntries.length > 0 && (
          <SelectField
            ariaLabel={`${def.label} variable`}
            value={colorEntries.find(([, hex]) => hex === strVal)?.[1] ?? ''}
            onChange={(next) => { if (next) onChange(def.key, next); }}
            className="max-w-24 shrink-0"
          >
            <option value="">Token</option>
            {colorEntries.map(([name, hex]) => <option key={name} value={hex}>{name}</option>)}
          </SelectField>
        )}
      </div>
    );
  }
  if (def.type === 'image') {
    const hasCurrentRef = !strVal || imageAssets.some((item) => (item.nodeId ?? item.hash) === strVal);
    return (
      <SelectField id={id} paramKey={def.key} ariaLabel={def.label} value={strVal} onChange={(next) => onChange(def.key, next)}>
        <option value="">None</option>
        {!hasCurrentRef && <option value={strVal}>{strVal}</option>}
        {imageAssets.map((item) => {
          const ref = item.nodeId ?? item.hash;
          return <option key={ref} value={ref}>{item.name}</option>;
        })}
      </SelectField>
    );
  }
  if (def.type === 'font') {
    const families = strVal && !fontFamilies.includes(strVal) ? [strVal, ...fontFamilies] : fontFamilies;
    return (
      <SelectField id={id} paramKey={def.key} ariaLabel={def.label} value={strVal} onChange={(next) => onChange(def.key, next)}>
        {families.map((fam) => <option key={fam} value={fam}>{fam}</option>)}
      </SelectField>
    );
  }
  if (strVal.includes('\n') || String(def.default).includes('\n')) {
    return (
      <textarea id={id} rows={2} data-param-input={def.key} aria-label={def.label} value={strVal}
        onChange={(ev) => onChange(def.key, ev.currentTarget.value)} className={`${INSPECTOR_FIELD} min-h-14 w-full resize-y py-1.5`} />
    );
  }
  return (
    <input id={id} type="text" data-param-input={def.key} aria-label={def.label} value={strVal}
      onChange={(ev) => onChange(def.key, ev.currentTarget.value)} className={INPUT_CLASS} />
  );
}
