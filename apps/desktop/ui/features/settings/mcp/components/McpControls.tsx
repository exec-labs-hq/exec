import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';

/** Native keyboard and menu behavior, styled like the other settings fields. */
export function McpSelect({ id, value, disabled = false, onChange, children }: {
  id: string;
  value: string | number;
  disabled?: boolean;
  onChange: (value: string) => void;
  children: React.ReactNode;
}): React.JSX.Element {
  return <div className="relative flex h-7 min-w-0 flex-1 items-center rounded-sm border border-border bg-card focus-within:border-border-strong">
    <select id={id} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}
      className="h-full w-full min-w-0 appearance-none truncate rounded-sm bg-transparent pl-2 pr-7 type-caption text-foreground outline-none disabled:opacity-50">
      {children}
    </select>
    <span aria-hidden="true" className="pointer-events-none absolute right-2 text-muted-foreground"><Icon icon={ChevronDownGlyph} size="xsm" color="inherit" /></span>
  </div>;
}

/** A full-width native disclosure with the same explicit chevron in every panel. */
export function McpDisclosure({ label, children, className }: {
  label: string;
  children: React.ReactNode;
  className?: string;
}): React.JSX.Element {
  return <details className={`group/mcp ${className ?? ''}`}>
    <summary className="flex w-full cursor-pointer list-none items-center gap-2 rounded-sm px-3.5 py-3 type-caption font-medium text-foreground interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
      <span aria-hidden="true" className="shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) group-open/mcp:rotate-90"><Icon icon={ChevronRightGlyph} size="xsm" color="inherit" /></span>
      <span>{label}</span>
    </summary>
    {children}
  </details>;
}
