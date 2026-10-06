import { Icon, type IconType } from '@astryxdesign/core/Icon';

import { SearchGlyph } from '../../../components/icons/index.js';

export function Pill({
  label,
  count,
  selected,
  onSelect,
  glyph,
  role = 'tab',
}: {
  label: string;
  count?: number;
  selected: boolean;
  onSelect: () => void;
  glyph?: IconType;
  role?: 'tab' | 'radio';
}): React.JSX.Element {
  return (
    <button
      type="button"
      role={role}
      tabIndex={role === 'radio' ? selected ? 0 : -1 : undefined}
      aria-selected={role === 'tab' ? selected : undefined}
      aria-checked={role === 'radio' ? selected : undefined}
      className={`inline-flex h-7 items-center gap-1.5 rounded-sm px-2.5 text-[11.5px] outline-none transition-colors duration-(--duration-fast) focus-visible:bg-accent ${selected ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
      onClick={onSelect}
    >
      {glyph && <span className="flex shrink-0"><Icon icon={glyph} size="xsm" color="inherit" /></span>}
      {label}
      {count !== undefined && <span className="text-muted-foreground/70">{count}</span>}
    </button>
  );
}

export function PillGroup({
  label,
  children,
  role = 'tablist',
}: {
  label: string;
  children: React.ReactNode;
  role?: 'tablist' | 'radiogroup';
}): React.JSX.Element {
  return <div className="flex items-center gap-0.5" role={role} aria-label={label} onKeyDown={(event) => {
    if (role !== 'radiogroup' || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const current = radios.indexOf(event.target as HTMLButtonElement);
    if (current < 0 || !radios.length) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? radios.length - 1 : (current + (['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1) + radios.length) % radios.length;
    radios[next]?.focus(); radios[next]?.click();
  }}>{children}</div>;
}

export function Divider(): React.JSX.Element {
  return <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border" />;
}

export function SearchField({ value, onChange, placeholder, label, className = 'w-[240px]' }: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
  className?: string;
}): React.JSX.Element {
  return (
    <label className={`relative flex h-7 items-center rounded-sm border border-border bg-background px-2.5 transition-colors duration-(--duration-fast) focus-within:border-border-strong ${className}`}>
      <span className="pointer-events-none mr-2 flex shrink-0 text-muted-foreground">
        <Icon icon={SearchGlyph} size="xsm" color="inherit" />
      </span>
      <input
        type="search"
        aria-label={label}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 flex-1 bg-transparent text-[11.5px] text-foreground outline-none placeholder:text-muted-foreground"
      />
    </label>
  );
}
