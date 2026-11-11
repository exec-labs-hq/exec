import { Icon } from '@astryxdesign/core/Icon';

import { ChevronDownGlyph } from '../../../../components/icons/index.js';

/**
 * A native select with the same chevron, height, and type as every other settings field.
 * Native so the menu, keyboard, and screen reader behavior come from the platform.
 */
export function SettingsSelect({
  value,
  onChange,
  ariaLabel,
  disabled = false,
  children,
}: {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  disabled?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="relative flex h-7 w-40 shrink-0 items-center rounded-sm border border-border bg-card focus-within:border-border-strong">
      <select
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="h-full w-full min-w-0 appearance-none truncate rounded-sm bg-transparent pl-2 pr-7 type-caption text-foreground outline-none disabled:opacity-50"
      >
        {children}
      </select>
      <span aria-hidden="true" className="pointer-events-none absolute right-2 text-muted-foreground">
        <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
      </span>
    </div>
  );
}
