import { useState } from 'react';
import type {
  StudioMediaModel,
  StudioMediaParam,
} from '../../../../platform/tauri/studio/media-models.js';
import {
  isValueValidForParam,
  parseCatalogDefault,
  type ChipSetting,
  type MediaParamValue,
  type PersonChipMap,
} from '../model/media-settings.js';

function humanizeParamName(key: string): string {
  if (key === 'length_s') return 'Length';
  if (key === 'aspect_ratio') return 'Ratio';
  return key
    .split('_')
    .map((part, idx) => (idx === 0 ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join(' ');
}

function formatRangeValue(key: string, value: number): string {
  if (key === 'length_s') return `${value}s`;
  if (key === 'speed') return `${value}x`;
  return String(value);
}

function rangeStep(key: string, spec: StudioMediaParam): number {
  if (key === 'speed') return 0.1;
  if (key === 'length_s') return 5;
  if (spec.max !== undefined && spec.min !== undefined && spec.max - spec.min <= 4) {
    return 0.25;
  }
  return 1;
}

/**
 * Dynamic model-driven option chips rendered directly from `model.params` (`GET /v1/media/models?kind=...`).
 * Every selectable parameter exposes `Auto` alongside concrete catalog values.
 */
export function CanvasGenerateOptions({
  model,
  chips,
  savedParams,
  onChangeChip,
}: {
  model: StudioMediaModel | null;
  chips: PersonChipMap;
  savedParams: Readonly<Record<string, MediaParamValue | undefined>>;
  onChangeChip: (key: string, value: ChipSetting) => void;
}): React.JSX.Element | null {
  const [openEnumKey, setOpenEnumKey] = useState<string | null>(null);
  if (!model) return null;

  const entries = Object.entries(model.params).filter(([, spec]) => spec.type !== 'text');
  if (entries.length === 0) return null;

  const resolveDisplay = (key: string, spec: StudioMediaParam) => {
    const chip = chips[key];
    if (chip !== undefined && chip !== 'auto' && isValueValidForParam(spec, chip)) {
      return { isAuto: false, value: chip };
    }
    if (chip === 'auto') {
      return { isAuto: true, value: parseCatalogDefault(spec) };
    }
    const saved = savedParams[key];
    if (isValueValidForParam(spec, saved)) {
      return { isAuto: false, value: saved };
    }
    return { isAuto: true, value: parseCatalogDefault(spec) };
  };

  return (
    <div className="flex flex-wrap items-center gap-1 px-2 py-1.5" aria-label="Generation options">
      {entries.map(([key, spec]) => {
        const label = humanizeParamName(key);
        const display = resolveDisplay(key, spec);

        if (spec.type === 'enum') {
          const isOpen = openEnumKey === key;
          const summary = display.isAuto ? 'Auto' : String(display.value ?? 'Auto');
          return (
            <div key={key} className="relative">
              <button
                type="button"
                aria-label={`${label}: ${summary}`}
                aria-expanded={isOpen}
                onClick={() => setOpenEnumKey(isOpen ? null : key)}
                className="flex h-6 items-center gap-1 rounded-sm border border-border px-2 type-caption text-foreground transition-colors duration-(--duration-fast) interactive-surface"
              >
                <span className="text-muted-foreground">{label}:</span>
                <span className="font-medium">{summary}</span>
              </button>
              {isOpen && (
                <div
                  role="listbox"
                  aria-label={label}
                  className="absolute left-0 top-full z-50 mt-1 min-w-28 rounded-card border border-border-strong bg-card p-1 shadow-floating"
                >
                  <div
                    role="option"
                    aria-selected={display.isAuto}
                    tabIndex={0}
                    onClick={() => {
                      onChangeChip(key, 'auto');
                      setOpenEnumKey(null);
                    }}
                    className="cursor-pointer rounded-sm px-2 py-1 type-caption text-foreground interactive-surface"
                  >
                    Auto
                  </div>
                  {spec.values.map((option) => (
                    <div
                      key={option}
                      role="option"
                      aria-selected={!display.isAuto && display.value === option}
                      tabIndex={0}
                      onClick={() => {
                        onChangeChip(key, option);
                        setOpenEnumKey(null);
                      }}
                      className="cursor-pointer rounded-sm px-2 py-1 type-caption text-foreground interactive-surface"
                    >
                      {option}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        }

        if (spec.type === 'boolean') {
          const textVal = display.isAuto
            ? 'Auto'
            : display.value === true
              ? 'On'
              : 'Off';
          return (
            <button
              key={key}
              type="button"
              aria-label={`${label}: ${textVal}`}
              onClick={() => {
                if (display.isAuto) onChangeChip(key, true);
                else if (display.value === true) onChangeChip(key, false);
                else onChangeChip(key, 'auto');
              }}
              className="flex h-6 items-center gap-1 rounded-sm border border-border px-2 type-caption text-foreground transition-colors duration-(--duration-fast) interactive-surface"
            >
              <span className="text-muted-foreground">{label}:</span>
              <span className="font-medium">{textVal}</span>
            </button>
          );
        }

        // Range parameter: fixed when min === max (e.g. Lyria 3 Clip fixed 30s).
        if (spec.min !== undefined && spec.max !== undefined && spec.min === spec.max) {
          return (
            <span
              key={key}
              aria-label={`${label}: ${formatRangeValue(key, spec.min)}`}
              className="flex h-6 items-center gap-1 rounded-sm border border-border px-2 type-caption text-muted-foreground"
            >
              <span>{label}:</span>
              <span className="font-medium text-foreground">
                {formatRangeValue(key, spec.min)}
              </span>
            </span>
          );
        }

        const numeric =
          typeof display.value === 'number'
            ? display.value
            : (spec.min ?? 1);
        const step = rangeStep(key, spec);
        const clamp = (n: number) => {
          const rounded = Number(n.toFixed(2));
          const lo = spec.min ?? rounded;
          const hi = spec.max ?? rounded;
          return Math.max(lo, Math.min(hi, rounded));
        };

        return (
          <div
            key={key}
            className="flex h-6 items-center gap-0.5 rounded-sm border border-border px-1.5 type-caption text-foreground"
          >
            <button
              type="button"
              aria-label={`${label} Auto`}
              onClick={() =>
                onChangeChip(key, display.isAuto ? clamp(numeric) : 'auto')
              }
              className="rounded-sm px-1 text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground"
            >
              {label}: {display.isAuto ? 'Auto' : formatRangeValue(key, numeric)}
            </button>
            <button
              type="button"
              aria-label={`Decrease ${label}`}
              onClick={() => onChangeChip(key, clamp(numeric - step))}
              className="rounded-sm px-1 text-muted-foreground interactive-surface"
            >
              -
            </button>
            <button
              type="button"
              aria-label={`Increase ${label}`}
              onClick={() => onChangeChip(key, clamp(numeric + step))}
              className="rounded-sm px-1 text-muted-foreground interactive-surface"
            >
              +
            </button>
          </div>
        );
      })}
    </div>
  );
}
