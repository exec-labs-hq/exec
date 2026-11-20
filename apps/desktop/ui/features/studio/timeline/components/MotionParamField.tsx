import type { ParamDef, ParamValue } from 'exec-video/model';
import type { TimelineAssetItem } from '../model/asset-items.js';

export interface MotionParamFieldProps {
  readonly def: ParamDef;
  readonly value: ParamValue | undefined;
  readonly imageAssets: readonly TimelineAssetItem[];
  readonly brandColors: Readonly<Record<string, string>>;
  readonly fontFamilies: readonly string[];
  readonly onChange: (key: string, value: ParamValue) => void;
}

const INPUT_CLASS =
  'h-6 w-full rounded-sm border border-border bg-control px-1.5 type-micro text-foreground outline-none focus-visible:ring-1 focus-visible:ring-primary';

export function MotionParamField({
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
        type="button"
        role="switch"
        data-param-input={def.key}
        aria-label={def.label}
        aria-checked={checked}
        onClick={() => onChange(def.key, !checked)}
        className={`inline-flex h-6 items-center rounded-compact-control border border-border px-2 type-micro transition-colors duration-(--duration-fast) ${
          checked ? 'bg-accent font-medium text-primary' : 'bg-control text-muted-foreground hover:text-foreground'
        }`}
      >
        {checked ? 'On' : 'Off'}
      </button>
    );
  }
  if (def.type === 'enum') {
    return (
      <select
        data-param-input={def.key}
        aria-label={def.label}
        value={strVal}
        onChange={(ev) => onChange(def.key, ev.currentTarget.value)}
        className={INPUT_CLASS}
      >
        {(def.options ?? []).map((opt) => (
          <option key={opt} value={opt}>{opt}</option>
        ))}
      </select>
    );
  }
  if (def.type === 'number') {
    const numVal = typeof value === 'number' ? value : Number(def.default ?? 0);
    const step = def.max !== undefined && def.max - (def.min ?? 0) <= 4 ? 0.05 : 1;
    return (
      <input
        type="number"
        data-param-input={def.key}
        aria-label={def.label}
        min={def.min}
        max={def.max}
        step={step}
        value={String(numVal)}
        onChange={(ev) => {
          const parsed = Number(ev.currentTarget.value);
          if (!Number.isFinite(parsed)) return;
          onChange(def.key, Math.max(def.min ?? -Infinity, Math.min(def.max ?? Infinity, parsed)));
        }}
        className={`${INPUT_CLASS} text-right tabular-nums`}
      />
    );
  }
  if (def.type === 'color') {
    const colorEntries = Object.entries(brandColors);
    return (
      <div className="flex items-center gap-1">
        {colorEntries.length > 0 && (
          <select
            aria-label={`${def.label} variable`}
            value={colorEntries.find(([, hex]) => hex === strVal)?.[1] ?? ''}
            onChange={(ev) => {
              if (ev.currentTarget.value) onChange(def.key, ev.currentTarget.value);
            }}
            className="h-6 max-w-20 rounded-sm border border-border bg-control px-1 type-micro text-muted-foreground outline-none focus-visible:ring-1 focus-visible:ring-primary"
          >
            <option value="">Token</option>
            {colorEntries.map(([name, hex]) => (
              <option key={name} value={hex}>{name}</option>
            ))}
          </select>
        )}
        <input
          type="text"
          data-param-input={def.key}
          aria-label={def.label}
          value={strVal}
          onChange={(ev) => onChange(def.key, ev.currentTarget.value)}
          className={`${INPUT_CLASS} tabular-nums`}
        />
      </div>
    );
  }
  if (def.type === 'image') {
    const hasCurrentRef = !strVal || imageAssets.some((item) => (item.nodeId ?? item.hash) === strVal);
    return (
      <select
        data-param-input={def.key}
        aria-label={def.label}
        value={strVal}
        onChange={(ev) => onChange(def.key, ev.currentTarget.value)}
        className={INPUT_CLASS}
      >
        <option value="">None</option>
        {!hasCurrentRef && <option value={strVal}>{strVal}</option>}
        {imageAssets.map((item) => {
          const ref = item.nodeId ?? item.hash;
          return <option key={ref} value={ref}>{item.name}</option>;
        })}
      </select>
    );
  }
  if (def.type === 'font') {
    const families = strVal && !fontFamilies.includes(strVal) ? [strVal, ...fontFamilies] : fontFamilies;
    return (
      <select
        data-param-input={def.key}
        aria-label={def.label}
        value={strVal}
        onChange={(ev) => onChange(def.key, ev.currentTarget.value)}
        className={INPUT_CLASS}
      >
        {families.map((fam) => (
          <option key={fam} value={fam}>{fam}</option>
        ))}
      </select>
    );
  }
  if (strVal.includes('\n') || String(def.default).includes('\n')) {
    return (
      <textarea
        rows={2}
        data-param-input={def.key}
        aria-label={def.label}
        value={strVal}
        onChange={(ev) => onChange(def.key, ev.currentTarget.value)}
        className="w-full rounded-sm border border-border bg-control px-1.5 py-1 type-micro text-foreground outline-none focus-visible:ring-1 focus-visible:ring-primary"
      />
    );
  }
  return (
    <input
      type="text"
      data-param-input={def.key}
      aria-label={def.label}
      value={strVal}
      onChange={(ev) => onChange(def.key, ev.currentTarget.value)}
      className={INPUT_CLASS}
    />
  );
}
