import { useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { ChevronRightGlyph } from '../../../../components/icons/index.js';
import { reviewPatchLines } from '../model/patch-lines.js';

export { CompactSelect } from './CompactSelect.js';

export const fieldClass =
  'w-full rounded-compact-control border border-border bg-background px-2 py-1.5 text-xs text-foreground outline-none transition-colors duration-(--duration-fast) placeholder:text-muted-foreground focus:border-primary disabled:opacity-45';

export const compactInputClass =
  'h-7 w-full min-w-0 rounded-compact-control border border-border bg-background px-2 text-xs text-foreground outline-none transition-colors duration-(--duration-fast) placeholder:text-muted-foreground focus:border-primary disabled:opacity-45';

/** One grouped surface, shared with the review dialog: rounded, hairline border, clipped rows. */
export const cardClass =
  'overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline';

/** Header row of a grouped surface; the wash spans edge to edge. */
export const cardHeaderClass =
  'flex h-8 w-full cursor-pointer items-center gap-1.5 px-2.5 text-left text-xs font-medium text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring';

/** Rows that run edge to edge inside a bordered group, joined by connected hairlines. */
export function RowList({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div className="divide-rows overflow-hidden rounded-compact-control border border-border bg-background/40">
      {children}
    </div>
  );
}

export type ActionVariant = 'secondary' | 'primary' | 'ghost' | 'destructive';

/** Compact 24px IDE button with 5px radius and optional leading glyph. */
export function Action({
  children,
  danger = false,
  disabled = false,
  variant = 'secondary',
  icon,
  fullWidth = false,
  className = '',
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'disabled'> & {
  children: string;
  danger?: boolean;
  disabled?: boolean;
  variant?: ActionVariant;
  icon?: IconType;
  fullWidth?: boolean;
}): React.JSX.Element {
  const variantClass =
    variant === 'primary'
      ? 'border border-primary/60 bg-primary text-primary-foreground hover:opacity-90 disabled:border-border disabled:bg-muted disabled:text-muted-foreground'
      : variant === 'destructive'
        ? 'border border-destructive/50 bg-destructive text-destructive-foreground hover:opacity-90'
        : variant === 'ghost'
          ? `border border-transparent interactive-surface ${danger ? 'text-danger hover:text-danger' : 'text-muted-foreground hover:text-foreground'}`
          : `border border-border bg-card shadow-inset-hairline interactive-surface ${
              danger
                ? 'text-danger hover:border-destructive/50'
                : 'text-foreground hover:border-border-strong'
            }`;

  return (
    <button
      {...props}
      type={props.type ?? 'button'}
      disabled={disabled}
      className={`inline-flex h-6 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-compact-control px-2 text-xs font-medium outline-none transition-colors duration-(--duration-fast) focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:cursor-default disabled:opacity-45 ${variantClass} ${fullWidth ? 'w-full' : ''} ${className}`.trim()}
    >
      {icon && <Icon icon={icon} size="xsm" color="inherit" />}
      <span className="truncate">{children}</span>
    </button>
  );
}

/** Compact 24px square icon action matching VS Code Source Control toolbars. */
export function CompactIconAction({
  label,
  icon,
  onClick,
  disabled = false,
  danger = false,
  bordered = false,
  type = 'button',
}: {
  label: string;
  icon: IconType;
  onClick?: () => void;
  disabled?: boolean;
  danger?: boolean;
  bordered?: boolean;
  type?: 'button' | 'submit';
}): React.JSX.Element {
  const button = (
    <button
      type={type}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex shrink-0 cursor-pointer items-center justify-center rounded-compact-control outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:cursor-default disabled:opacity-40 ${
        bordered ? 'size-7 border border-border bg-card' : 'size-6'
      } ${danger ? 'text-muted-foreground hover:text-danger' : 'text-muted-foreground hover:text-foreground'}`}
    >
      <Icon icon={icon} size="xsm" color="inherit" />
    </button>
  );
  return (
    <Tooltip content={label} hasHoverIndication={false}>
      {button}
    </Tooltip>
  );
}

/** Compact 28px IDE submit button; defaults to full-width so sidebar forms never leave ragged gaps. */
export function Submit({
  label,
  disabled = false,
  fullWidth = true,
  icon,
}: {
  label: string;
  disabled?: boolean;
  fullWidth?: boolean;
  icon?: IconType;
}): React.JSX.Element {
  return (
    <button
      type="submit"
      aria-label={label}
      disabled={disabled}
      className={`inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-compact-control border border-primary/60 bg-primary px-2.5 text-xs font-medium text-primary-foreground outline-none transition-opacity duration-(--duration-fast) hover:opacity-90 focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:cursor-default disabled:border-border disabled:bg-muted disabled:text-muted-foreground ${
        fullWidth ? 'w-full' : 'self-end'
      }`}
    >
      {icon && <Icon icon={icon} size="xsm" color="inherit" />}
      <span className="truncate">{label}</span>
    </button>
  );
}

export function Section({
  title,
  count,
  children,
  trailing,
}: {
  title: string;
  count?: string | number;
  children: ReactNode;
  trailing?: ReactNode;
}): React.JSX.Element {
  return (
    <section className={`${cardClass} px-2.5 py-2`}>
      <div className="mb-1.5 flex min-h-5 items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <h3 className="truncate text-xs font-medium text-muted-foreground">{title}</h3>
          {count !== undefined && (
            <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-pill bg-muted px-1.5 tabular-nums type-micro text-muted-foreground">
              {count}
            </span>
          )}
        </div>
        {trailing && <div className="flex shrink-0 items-center gap-0.5">{trailing}</div>}
      </div>
      {children}
    </section>
  );
}

export function DetailsSection({
  title,
  badge,
  defaultOpen = false,
  open,
  onToggle,
  trailing,
  children,
}: {
  title: string;
  badge?: string | number;
  defaultOpen?: boolean;
  open?: boolean;
  onToggle?: () => void;
  trailing?: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isOpen = open ?? uncontrolledOpen;

  return (
    <details className={`group/details ${cardClass}`} open={isOpen}>
      <summary
        onClick={(event) => {
          event.preventDefault();
          if (onToggle) onToggle();
          else setUncontrolledOpen((current) => !current);
        }}
        className={`${cardHeaderClass} list-none [&::-webkit-details-marker]:hidden`}
      >
        <span
          className={`flex size-3.5 shrink-0 items-center justify-center transition-transform duration-(--duration-fast) ${
            isOpen ? 'rotate-90' : ''
          }`}
        >
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {trailing}
        {badge !== undefined && (
          <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-pill bg-muted px-1.5 tabular-nums type-micro text-muted-foreground">
            {badge}
          </span>
        )}
      </summary>
      <div hidden={!isOpen} className="border-t border-border px-2.5 py-2">
        {children}
      </div>
    </details>
  );
}

export function UnifiedDiffView({
  patch,
  emptyLabel = 'No text changes to display.',
}: {
  patch: string;
  emptyLabel?: string;
}): React.JSX.Element {
  if (!patch.trim()) {
    return <p className="px-2 py-2 text-xs text-muted-foreground">{emptyLabel}</p>;
  }
  const lines = reviewPatchLines(patch);
  return (
    <div className="quiet-scrollbar max-h-64 overflow-auto py-1 font-mono type-mono">
      {lines.map((line) => {
        const lineNo = line.newLine ?? line.oldLine;
        const added = line.text.startsWith('+') && line.side === 'RIGHT';
        const removed = line.text.startsWith('-') && line.side === 'LEFT';
        const hunk = line.text.startsWith('@@');
        const rowTone = added
          ? 'bg-success/10 text-success'
          : removed
            ? 'bg-danger/10 text-danger'
            : hunk
              ? 'bg-muted/60 text-muted-foreground'
              : 'text-foreground/85';
        return (
          <div key={line.key} className={`flex min-w-max items-baseline gap-2 px-2 py-0.5 ${rowTone}`}>
            <span className="w-6 shrink-0 select-none text-right tabular-nums text-muted-foreground/60">
              {lineNo ?? ''}
            </span>
            <span className="whitespace-pre">{line.text}</span>
          </div>
        );
      })}
    </div>
  );
}
