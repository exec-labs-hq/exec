import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { CheckGlyph, ChevronDownGlyph } from '../../../../components/icons/index.js';
import type { StudioMediaModel, StudioMediaParam } from '../../../../platform/tauri/studio/media-models.js';
import {
  isValueValidForParam, parseCatalogDefault, type ChipSetting, type MediaParamValue, type PersonChipMap,
} from '../model/media-settings.js';

function humanizeParamName(key: string): string {
  if (key === 'length_s') return 'Length';
  if (key === 'aspect_ratio') return 'Ratio';
  return key.split('_').map((part, idx) => (idx === 0 ? part.charAt(0).toUpperCase() + part.slice(1) : part)).join(' ');
}

function formatRangeValue(key: string, value: number): string {
  if (key === 'length_s') return `${value}s`;
  if (key === 'speed') return `${value}x`;
  return String(value);
}

function rangeStep(key: string, spec: StudioMediaParam): number {
  if (key === 'speed') return 0.1;
  if (key === 'length_s') return 5;
  if (spec.max !== undefined && spec.min !== undefined && spec.max - spec.min <= 4) return 0.25;
  return 1;
}

function OptionEnumChip({ label, summary, isAuto, value, options, isOpen, onToggle, onClose, onSelect }: {
  label: string; summary: string; isAuto: boolean; value: MediaParamValue | undefined;
  options: readonly string[]; isOpen: boolean; onToggle: () => void; onClose: () => void; onSelect: (next: ChipSetting) => void;
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const listId = useId();

  useEffect(() => {
    if (!isOpen) return;
    const container = containerRef.current;
    const items = container?.querySelectorAll<HTMLElement>('[role="option"]');
    (container?.querySelector<HTMLElement>('[aria-selected="true"]') ?? items?.[0])?.focus();
    const doc = container?.ownerDocument ?? document;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !container?.contains(event.target)) onCloseRef.current();
    };
    doc.addEventListener('pointerdown', onPointerDown);
    return () => doc.removeEventListener('pointerdown', onPointerDown);
  }, [isOpen]);

  const allItems: readonly { key: ChipSetting; text: string; selected: boolean }[] = [
    { key: 'auto', text: 'Auto', selected: isAuto },
    ...options.map((opt) => ({ key: opt, text: opt, selected: !isAuto && value === opt })),
  ];

  return (
    <div
      ref={containerRef}
      className="relative"
      onKeyDown={isOpen ? (event) => {
        if (event.key === 'Escape') {
          event.preventDefault(); event.stopPropagation(); onClose(); triggerRef.current?.focus(); return;
        }
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]'));
        const idx = items.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLElement);
        const target =
          event.key === 'ArrowDown' ? items[(idx + 1) % items.length]
          : event.key === 'ArrowUp' ? items[(idx - 1 + items.length) % items.length]
          : event.key === 'Home' ? items[0]
          : event.key === 'End' ? items.at(-1)
          : undefined;
        if (!target) return;
        event.preventDefault();
        event.stopPropagation();
        target.focus();
      } : undefined}
    >
      <button ref={triggerRef} type="button" aria-label={`${label}: ${summary}`} aria-haspopup="listbox" aria-expanded={isOpen} aria-controls={isOpen ? listId : undefined} onClick={onToggle}
        className="flex h-6 cursor-pointer items-center gap-1 rounded-compact-control border border-border px-2 type-caption text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring">
        <span className="text-muted-foreground">{label}:</span>
        <span className="font-medium">{summary}</span>
        <span className="flex shrink-0 items-center text-muted-foreground" aria-hidden="true"><Icon icon={ChevronDownGlyph} size="xsm" color="inherit" /></span>
      </button>
      {isOpen && (
        <div
          id={listId}
          role="listbox"
          aria-label={label}
          className="quiet-scrollbar absolute bottom-full left-0 z-50 mb-1 flex max-h-48 min-w-32 flex-col gap-0.5 overflow-y-auto rounded-card border border-border-strong bg-floating-panel p-1 shadow-floating"
        >
          {allItems.map((item) => (
            <button key={String(item.key)} type="button" role="option" aria-selected={item.selected} tabIndex={-1}
              onClick={() => { onSelect(item.key); onClose(); triggerRef.current?.focus(); }}
              className={`flex h-6 w-full cursor-pointer items-center justify-between gap-2 rounded-compact-control px-2 text-left type-caption outline-none transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                item.selected ? 'bg-accent font-medium text-foreground' : 'text-foreground interactive-surface'
              }`}
            >
              <span className="truncate">{item.text}</span>
              {item.selected && <Icon icon={CheckGlyph} size="xsm" color="primary" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Dynamic model-driven option chips rendered from `model.params` with leading `Auto`. */
export function CanvasGenerateOptions({ model, chips, savedParams, onChangeChip, nativeEnums = false }: {
  model: StudioMediaModel | null;
  chips: PersonChipMap;
  savedParams: Readonly<Record<string, MediaParamValue | undefined>>;
  onChangeChip: (key: string, value: ChipSetting) => void;
  nativeEnums?: boolean;
}): React.JSX.Element | null {
  const [openEnumKey, setOpenEnumKey] = useState<string | null>(null);
  if (!model) return null;
  const entries = Object.entries(model.params).filter(([, spec]) => spec.type !== 'text');
  if (entries.length === 0) return null;

  return (
    <div className={`flex flex-wrap items-center gap-1 py-1.5 ${nativeEnums ? '' : 'px-2'}`} aria-label="Generation options">
      {entries.map(([key, spec]) => {
        const label = humanizeParamName(key);
        const chip = chips[key];
        const saved = savedParams[key];
        const display =
          chip !== undefined && chip !== 'auto' && isValueValidForParam(spec, chip)
            ? { isAuto: false, value: chip }
            : chip === 'auto'
              ? { isAuto: true, value: parseCatalogDefault(spec) }
              : isValueValidForParam(spec, saved)
                ? { isAuto: false, value: saved }
                : { isAuto: true, value: parseCatalogDefault(spec) };

        if (spec.type === 'enum') {
          if (nativeEnums) {
            return (
              <label key={key} className="relative flex h-6 min-w-0 items-center gap-1 rounded-compact-control border border-border bg-card pl-2 type-caption transition-colors duration-(--duration-fast) focus-within:border-border-strong focus-within:ring-2 focus-within:ring-ring/70">
                <span className="text-muted-foreground">{label}</span>
                <select
                  aria-label={label}
                  value={display.isAuto ? '' : String(display.value)}
                  onChange={(event) => onChangeChip(key, event.currentTarget.value || 'auto')}
                  className="h-full min-w-0 appearance-none truncate bg-transparent pr-5 text-foreground outline-none"
                >
                  <option value="">Auto</option>
                  {spec.values.map((option) => <option key={option} value={option}>{option}</option>)}
                </select>
                <span className="pointer-events-none absolute right-1.5 flex items-center text-muted-foreground" aria-hidden="true">
                  <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
                </span>
              </label>
            );
          }
          return (
            <OptionEnumChip
              key={key}
              label={label}
              summary={display.isAuto ? 'Auto' : String(display.value ?? 'Auto')}
              isAuto={display.isAuto}
              value={display.value}
              options={spec.values}
              isOpen={openEnumKey === key}
              onToggle={() => setOpenEnumKey(openEnumKey === key ? null : key)}
              onClose={() => setOpenEnumKey(null)}
              onSelect={(next) => onChangeChip(key, next)}
            />
          );
        }

        if (spec.type === 'boolean') {
          const textVal = display.isAuto ? 'Auto' : display.value === true ? 'On' : 'Off';
          return (
            <button
              key={key}
              type="button"
              aria-label={`${label}: ${textVal}`}
              onClick={() => onChangeChip(key, display.isAuto ? true : display.value === true ? false : 'auto')}
              className="flex h-6 items-center gap-1 rounded-compact-control border border-border px-2 type-caption text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="text-muted-foreground">{label}:</span>
              <span className="font-medium">{textVal}</span>
            </button>
          );
        }

        if (spec.min !== undefined && spec.max !== undefined && spec.min === spec.max) {
          return (
            <span key={key} aria-label={`${label}: ${formatRangeValue(key, spec.min)}`} className="flex h-6 items-center gap-1 rounded-compact-control border border-border px-2 type-caption tabular-nums text-muted-foreground">
              <span>{label}:</span>
              <span className="font-medium text-foreground">{formatRangeValue(key, spec.min)}</span>
            </span>
          );
        }

        const numeric = typeof display.value === 'number' ? display.value : (spec.min ?? 1);
        const step = rangeStep(key, spec);
        const clamp = (n: number) => {
          const rounded = Number(n.toFixed(2));
          return Math.max(spec.min ?? rounded, Math.min(spec.max ?? rounded, rounded));
        };
        const atMin = spec.min !== undefined && !display.isAuto && numeric <= spec.min;
        const atMax = spec.max !== undefined && !display.isAuto && numeric >= spec.max;

        return (
          <div key={key} className="inline-flex items-center overflow-hidden rounded-compact-control border border-border bg-card/60 type-caption tabular-nums text-foreground">
            <button type="button" aria-label={`${label} Auto`} onClick={() => onChangeChip(key, display.isAuto ? clamp(numeric) : 'auto')}
              className="flex h-6 min-w-6 items-center px-2 text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              <span>{label}:</span>
              <span className="ml-1 font-medium text-foreground">{display.isAuto ? 'Auto' : formatRangeValue(key, numeric)}</span>
            </button>
            <button type="button" aria-label={`Decrease ${label}`} disabled={atMin} onClick={() => onChangeChip(key, clamp(numeric - step))}
              className="grid h-6 min-w-6 place-items-center border-l border-border px-1.5 text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40">
              −
            </button>
            <button type="button" aria-label={`Increase ${label}`} disabled={atMax} onClick={() => onChangeChip(key, clamp(numeric + step))}
              className="grid h-6 min-w-6 place-items-center border-l border-border px-1.5 text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40">
              +
            </button>
          </div>
        );
      })}
    </div>
  );
}
