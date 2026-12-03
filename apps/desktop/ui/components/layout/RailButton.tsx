import { Tooltip } from '@astryxdesign/core/Tooltip';

const RAIL_ROW =
  'flex w-full cursor-pointer items-center gap-2.5 rounded-sm px-2 py-1.5 text-left ' +
  'text-[13px] text-muted-foreground transition-colors duration-(--duration-fast) ' +
  'interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const RAIL_ROW_COLLAPSED =
  'relative mx-auto flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-sm ' +
  'text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export interface RailButtonProps {
  active: boolean;
  badge?: React.ReactNode;
  collapsed: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  hasAttention?: boolean;
  popup?: { expanded: boolean };
  buttonRef?: React.Ref<HTMLButtonElement>;
  id?: string;
  isPage?: boolean;
  role?: 'tab';
  ariaControls?: string;
  ariaDescribedBy?: string;
}

/** Shared rail action row: icon + label when expanded, Tooltip-labelled icon when collapsed. */
export function RailButton({
  active,
  badge,
  collapsed,
  hasAttention = false,
  icon,
  label,
  onClick,
  popup,
  buttonRef,
  id,
  isPage = false,
  role,
  ariaControls,
  ariaDescribedBy,
}: RailButtonProps): React.JSX.Element {
  const isTab = role === 'tab';
  const button = (
    <button
      ref={buttonRef}
      id={id}
      type="button"
      role={role}
      aria-current={isPage && active ? 'page' : undefined}
      aria-selected={isTab ? active : undefined}
      aria-controls={ariaControls}
      aria-describedby={ariaDescribedBy}
      tabIndex={isTab ? (active ? 0 : -1) : undefined}
      className={`${collapsed ? RAIL_ROW_COLLAPSED : RAIL_ROW} ${active ? 'bg-accent text-foreground' : ''}`}
      aria-label={collapsed ? label : undefined}
      aria-haspopup={popup ? 'dialog' : undefined}
      aria-expanded={popup?.expanded}
      onClick={onClick}
    >
      {icon}
      {collapsed ? (
        hasAttention && <span aria-hidden="true" className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary" />
      ) : (
        <>
          <span className="truncate">{label}</span>
          {badge}
        </>
      )}
    </button>
  );
  return collapsed ? (
    <Tooltip key={ariaDescribedBy ?? 'plain'} content={label} placement="end" hasHoverIndication={false}>
      {button}
    </Tooltip>
  ) : button;
}
