import { useEffect, useRef } from 'react';
import { sceneClamp } from '../../model/scene-edit.js';
import { INSPECTOR_FIELD } from '../inspector-classes.js';

interface SceneFieldProps {
  readonly label: string;
  readonly value: string | number;
  readonly onCommit: (value: string) => void;
  readonly disabled?: boolean;
  readonly type?: 'number' | 'text';
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly maxLength?: number;
  readonly spellCheck?: boolean | undefined;
}

export function SceneField({ label, value, onCommit, disabled, type = 'text', min, max, step, maxLength, spellCheck }: SceneFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  const dirty = useRef(false);
  const renderedValue = String(value);
  useEffect(() => {
    const el = input.current;
    if (el && !dirty.current) el.value = renderedValue;
  }, [renderedValue]);

  return (
    <label className="grid min-w-0 gap-1">
      <span className="truncate type-micro text-muted-foreground">{label}</span>
      <input
        ref={input}
        type={type}
        defaultValue={renderedValue}
        min={min}
        max={max}
        step={step}
        maxLength={maxLength}
        disabled={disabled}
        spellCheck={spellCheck}
        className={`${INSPECTOR_FIELD} h-7 w-full type-caption focus-visible:ring-2 focus-visible:ring-ring ${type === 'number' ? 'tabular-nums' : ''}`}
        onChange={() => { dirty.current = true; }}
        onBlur={(event) => {
          const el = event.currentTarget;
          if (dirty.current && el.value !== renderedValue) onCommit(el.value);
          dirty.current = false;
          el.value = renderedValue;
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === 'Escape') dirty.current = false;
          event.currentTarget.blur();
        }}
      />
    </label>
  );
}

interface SceneNumberFieldProps {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly disabled?: boolean;
  readonly onCommit: (number: number) => void;
}

export function SceneNumberField({ value, min, max, step = 1, onCommit, ...props }: SceneNumberFieldProps) {
  return (
    <SceneField
      {...props}
      type="number" value={value} min={min} max={max} step={step}
      onCommit={(raw) => {
        const next = sceneClamp(Number(raw), min, max);
        if (raw && Number.isFinite(next) && next !== value) onCommit(next);
      }}
    />
  );
}
