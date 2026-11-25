import { isValidElement, type JSX, type ReactNode } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';

export type EmptyStateVariant = 'hero' | 'slot' | 'compact';

export interface EmptyStateCardProps {
  /** 'hero' (full surface), 'slot' (sidebar/drawer row), or 'compact' (inline panel banner). Defaults to 'hero'. */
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
  if (isValidElement(icon)) return icon;
  return <Icon icon={icon as IconType} size={size} color="inherit" />;
}

/** Centralized Empty State primitive with dashed hairline borders and neutral surface contrast. */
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
    const slotInner = (
      <>
        {icon && (
          <div className="flex size-7 shrink-0 items-center justify-center rounded-compact-control bg-muted text-muted-foreground transition-colors duration-(--duration-fast) group-hover:text-foreground">
            {renderIcon(icon, 'xsm')}
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[12px] font-medium leading-tight text-foreground transition-colors duration-(--duration-fast)">
            {title}
          </span>
          {description && (
            <span className="truncate text-[10.5px] leading-tight text-muted-foreground">
              {description}
            </span>
          )}
        </div>
        {trailingAccessory}
      </>
    );
    if (!onClick) {
      return (
        <div className={`flex w-full items-center gap-2.5 rounded-sm border border-dashed border-border bg-card/40 p-2 text-left ${className}`.trim()}>
          {slotInner}
        </div>
      );
    }
    return (
      <button
        type="button"
        aria-label={ariaLabel ?? title}
        onClick={onClick}
        className={`group flex w-full items-center gap-2.5 rounded-sm border border-dashed border-border bg-card/40 p-2 text-left outline-none interactive-card focus-visible:ring-1 focus-visible:ring-ring cursor-pointer ${className}`.trim()}
      >
        {slotInner}
      </button>
    );
  }

  if (variant === 'compact') {
    return (
      <div className={`group flex w-full flex-col gap-2.5 rounded-sm border border-dashed border-border bg-card/30 p-3 text-left interactive-card ${className}`.trim()}>
        <div className="flex w-full items-start gap-2.5">
          {icon && (
            <div className="flex size-8 shrink-0 items-center justify-center rounded-compact-control bg-muted text-muted-foreground transition-colors duration-(--duration-fast) group-hover:text-foreground">
              {renderIcon(icon, 'xsm')}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-[12.5px] font-medium leading-snug text-foreground">{title}</p>
            {description && (
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">{description}</p>
            )}
          </div>
          {trailingAccessory}
        </div>
        {action && <div data-slot="empty-state-action" className="flex w-full items-center">{action}</div>}
      </div>
    );
  }

  const content = (
    <>
      {icon && (
        <div className="mb-4 flex size-12 items-center justify-center rounded-card border border-border/80 bg-muted text-muted-foreground shadow-inset-hairline transition-colors duration-(--duration-fast) group-hover:border-border-strong group-hover:text-foreground">
          {renderIcon(icon, 'md')}
        </div>
      )}
      <h3 className="text-base font-semibold tracking-tight text-foreground">{title}</h3>
      {description && (
        <p className="mt-2 max-w-sm type-caption leading-relaxed text-muted-foreground">{description}</p>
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
        className={`group flex flex-col items-center justify-center rounded-card border border-dashed border-border bg-card/40 px-8 py-10 text-center shadow-panel outline-none interactive-card focus-visible:ring-1 focus-visible:ring-ring cursor-pointer ${className}`.trim()}
      >
        {content}
      </button>
    );
  }

  return (
    <div className={`group flex flex-col items-center justify-center rounded-card border border-dashed border-border bg-card/40 px-8 py-10 text-center shadow-panel interactive-card ${className}`.trim()}>
      {content}
    </div>
  );
}
