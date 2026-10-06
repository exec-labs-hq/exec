import { isValidElement, type JSX, type ReactNode } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';

export type EmptyStateVariant = 'hero' | 'slot' | 'compact';

/** Modular design system token classes for global empty-state hover capability. */
export const EMPTY_STATE_HOVER_BORDER = 'hover:border-primary/40';
export const EMPTY_STATE_HOVER_BG_SLOT = 'hover:bg-card/70';
export const EMPTY_STATE_HOVER_BG_COMPACT = 'hover:bg-card/50';
export const EMPTY_STATE_HOVER_BG_HERO = 'hover:bg-card/60';
export const EMPTY_STATE_HOVER_BG_HERO_CLICKABLE = 'hover:bg-card/70';
export const EMPTY_STATE_HOVER_ICON = 'group-hover:bg-primary/15 group-hover:text-primary';
export const EMPTY_STATE_HOVER_TITLE = 'group-hover:text-foreground';
export const EMPTY_STATE_HOVER_DESC = 'group-hover:text-muted-foreground';
export const EMPTY_STATE_TRANSITION = 'transition-all duration-(--duration-fast) ease-standard';

export interface EmptyStateCardProps {
  /**
   * Visual variant:
   * - 'hero': Centered full surface with large icon badge (for full page empty states like plans, memory, document preview)
   * - 'slot': Compact interactive row with small icon tile (for sidebar disclosures, drawer buttons)
   * - 'compact': Inline banner with icon and text (for settings rows, side panels)
   * Defaults to 'hero'.
   */
  variant?: EmptyStateVariant;
  /** Primary icon: either an Astryx IconType or a custom ReactNode element. */
  icon?: IconType | ReactNode;
  /** Primary title. */
  title: string;
  /** Secondary description or explanation. */
  description?: string | ReactNode;
  /** Optional interactive action or button. */
  action?: ReactNode;
  /** When provided, renders the card as an interactive clickable button. */
  onClick?: () => void;
  /** Accessible label when clickable. Defaults to title. */
  ariaLabel?: string;
  /** Optional trailing accessory. */
  trailingAccessory?: ReactNode;
  /** Additional custom class names. */
  className?: string;
}

function renderIcon(icon: IconType | ReactNode, size: 'sm' | 'md' | 'xsm'): ReactNode {
  if (!icon) return null;
  if (isValidElement(icon)) {
    return icon;
  }
  return <Icon icon={icon as IconType} size={size} color="inherit" />;
}

/**
 * Centralized Empty State primitive for Exec desktop.
 * Implements the signature modern "Studio" empty state with dashed hairline borders,
 * elevated card surfaces, and dynamic accent hover transitions.
 */
export function EmptyStateCard({
  variant = 'hero',
  icon,
  title,
  description,
  action,
  onClick,
  ariaLabel,
  trailingAccessory,
  className = '',
}: EmptyStateCardProps): JSX.Element {
  if (variant === 'slot') {
    return (
      <button
        type="button"
        aria-label={ariaLabel ?? title}
        onClick={onClick}
        className={`group flex w-full items-center gap-2.5 rounded-sm border border-dashed border-border bg-card/40 p-2 text-left outline-none transition-all duration-(--duration-fast) ease-standard hover:border-primary/40 hover:bg-card/70 focus-visible:border-primary focus-visible:ring-1 focus-visible:ring-primary/50 cursor-pointer ${className}`.trim()}
      >
        {icon && (
          <div className="flex size-7 shrink-0 items-center justify-center rounded-compact-control bg-muted text-muted-foreground transition-colors duration-(--duration-fast) group-hover:bg-primary/15 group-hover:text-primary">
            {renderIcon(icon, 'xsm')}
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[12px] font-medium leading-tight text-foreground/80 transition-colors duration-(--duration-fast) group-hover:text-foreground">
            {title}
          </span>
          {description && (
            <span className="truncate text-[10.5px] leading-tight text-muted-foreground/70 transition-colors duration-(--duration-fast) group-hover:text-muted-foreground">
              {description}
            </span>
          )}
        </div>
        {trailingAccessory}
      </button>
    );
  }

  if (variant === 'compact') {
    return (
      <div
        className={`group flex w-full items-center gap-3 rounded-sm border border-dashed border-border bg-card/30 p-3 text-left transition-all duration-(--duration-fast) ease-standard hover:border-primary/40 hover:bg-card/50 ${className}`.trim()}
      >
        {icon && (
          <div className="flex size-8 shrink-0 items-center justify-center rounded-compact-control bg-muted text-muted-foreground transition-colors duration-(--duration-fast) group-hover:bg-primary/15 group-hover:text-primary">
            {renderIcon(icon, 'xsm')}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] font-medium leading-tight text-foreground/90 transition-colors duration-(--duration-fast) group-hover:text-foreground">
            {title}
          </p>
          {description && (
            <p className="mt-0.5 text-[11.5px] leading-tight text-muted-foreground/80 transition-colors duration-(--duration-fast) group-hover:text-muted-foreground">
              {description}
            </p>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
        {trailingAccessory}
      </div>
    );
  }

  // Hero variant (default)
  const content = (
    <>
      {icon && (
        <div className="mb-4 flex size-12 items-center justify-center rounded-card border border-border/80 bg-muted text-muted-foreground shadow-inset-hairline transition-all duration-(--duration-fast) ease-standard group-hover:scale-105 group-hover:border-primary/30 group-hover:bg-primary/15 group-hover:text-primary">
          {renderIcon(icon, 'md')}
        </div>
      )}
      <h3 className="text-base font-semibold tracking-tight text-foreground/90 transition-colors duration-(--duration-fast) group-hover:text-foreground">
        {title}
      </h3>
      {description && (
        <p className="mt-2 max-w-sm type-caption leading-relaxed text-muted-foreground/80 transition-colors duration-(--duration-fast) group-hover:text-muted-foreground">
          {description}
        </p>
      )}
      {action && <div className="mt-5 flex items-center justify-center gap-2">{action}</div>}
      {trailingAccessory && <div className="mt-4">{trailingAccessory}</div>}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        aria-label={ariaLabel ?? title}
        onClick={onClick}
        className={`group flex flex-col items-center justify-center rounded-card border border-dashed border-border bg-card/40 px-8 py-10 text-center shadow-panel outline-none transition-all duration-(--duration-fast) ease-standard hover:border-primary/40 hover:bg-card/70 focus-visible:border-primary focus-visible:ring-1 focus-visible:ring-primary/50 cursor-pointer ${className}`.trim()}
      >
        {content}
      </button>
    );
  }

  return (
    <div
      className={`group flex flex-col items-center justify-center rounded-card border border-dashed border-border bg-card/40 px-8 py-10 text-center shadow-panel transition-all duration-(--duration-fast) ease-standard hover:border-primary/40 hover:bg-card/60 ${className}`.trim()}
    >
      {content}
    </div>
  );
}
