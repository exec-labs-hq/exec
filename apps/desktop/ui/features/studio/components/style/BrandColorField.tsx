import { useId } from 'react';
import { colorToHex } from '@exec-studio/scene-graph/color';
import { BLACK } from '@exec-studio/scene-graph/constants';
import { normalizeHex } from '../../model/brand.js';

const DEFAULT_PICKER_HEX = colorToHex(BLACK).toLowerCase();

/**
 * One brand color: a swatch that opens the system color picker, and a hex field. Invalid input is marked right away,
 * and a valid value is tidied to six lowercase digits when the field loses focus.
 */
export function BrandColorField({ label, value, invalid, disabled, onChange }: {
  label: string;
  value: string;
  invalid: boolean;
  disabled: boolean;
  onChange: (next: string) => void;
}): React.JSX.Element {
  const id = useId();
  const hex = normalizeHex(value);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="type-micro text-muted-foreground">{label}</label>
      <div className="flex items-center gap-1.5">
        <label className="relative size-7 shrink-0 overflow-hidden rounded-compact-control border border-border interactive-surface has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
          <span aria-hidden="true" className="absolute inset-0" style={{ background: hex ?? 'transparent' }} />
          <input
            type="color"
            aria-label={`${label} color picker`}
            value={hex ?? DEFAULT_PICKER_HEX}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
            className="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          />
        </label>
        <input
          id={id}
          value={value}
          disabled={disabled}
          spellCheck={false}
          placeholder="Not set"
          aria-invalid={invalid || undefined}
          onChange={(event) => onChange(event.target.value)}
          onBlur={() => { if (hex && hex !== value) onChange(hex); }}
          className="h-7 min-w-0 flex-1 rounded-compact-control border border-border bg-background px-2 type-transcript font-mono text-foreground outline-none placeholder:text-muted-foreground focus:border-border-strong disabled:opacity-50 aria-[invalid=true]:border-destructive aria-[invalid=true]:focus:border-destructive"
        />
      </div>
    </div>
  );
}
