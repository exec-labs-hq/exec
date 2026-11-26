/** Shared anchored menu behavior for Console and final feature surfaces. */
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { useContext, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { CheckGlyph } from '../icons/index.js';
import { PopoverMenuContext, usePopoverMenu, type MenuPosition } from './usePopoverMenu.js';

export type { MenuPosition } from './usePopoverMenu.js';

export function PopoverMenu({
  target,
  width,
  ariaLabel,
  trigger,
  onDismiss,
  additionalSafeNodes,
  placement: preferredPlacement = 'below',
  header,
  footer,
  children,
}: {
  target: MenuPosition | null;
  width: number;
  ariaLabel: string;
  trigger: () => HTMLElement | null;
  onDismiss: () => void;
  additionalSafeNodes?: () => (HTMLElement | null)[];
  placement?: 'below' | 'above';
  header?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
}): React.JSX.Element | null {
  const { menuRef, position, onKeyDown, onClickCapture, selectRow, doc } = usePopoverMenu({
    target,
    width,
    preferredPlacement,
    trigger,
    onDismiss,
    additionalSafeNodes,
  });
  const actions = useMemo(() => ({ selectRow }), [selectRow]);

  if (!target || !position) return null;

  return createPortal(
    <PopoverMenuContext.Provider value={actions}>
      <div
        ref={menuRef}
        role="menu"
        aria-label={ariaLabel}
        data-placement={preferredPlacement}
        onKeyDown={onKeyDown}
        onClickCapture={onClickCapture}
        onClick={(event) => event.stopPropagation()}
        className="fixed z-[90] max-h-[calc(100vh-16px)] overflow-y-auto quiet-scrollbar rounded-card border border-border-strong bg-floating-panel p-1 shadow-floating"
        style={{ left: position.x, top: position.y, width }}
      >
        {header}
        {children}
        {footer}
      </div>
    </PopoverMenuContext.Provider>,
    doc.body,
  );
}

export function MenuDivider(): React.JSX.Element {
  return <div role="separator" className="my-1 h-px bg-border" />;
}

export function PopoverMenuRow({
  label,
  icon,
  trailing,
  destructive = false,
  active = false,
  checked,
  disabled = false,
  density = 'regular',
  keepOpen,
  onClick,
  onMouseEnter,
  onMouseLeave,
  onKeyDown,
  buttonRef,
  ariaHasPopup,
  ariaExpanded,
  dataClipAction,
}: {
  label: string;
  icon: IconType;
  trailing?: React.ReactNode;
  destructive?: boolean;
  active?: boolean;
  checked?: boolean;
  disabled?: boolean;
  density?: 'regular' | 'compact';
  keepOpen?: boolean;
  onClick: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  onKeyDown?: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
  buttonRef?: React.Ref<HTMLButtonElement>;
  ariaHasPopup?: 'menu' | boolean;
  ariaExpanded?: boolean;
  dataClipAction?: string;
}): React.JSX.Element {
  const menuContext = useContext(PopoverMenuContext);
  const role = checked !== undefined ? 'menuitemcheckbox' : 'menuitem';
  const resolvedTrailing = trailing ?? (checked ? <Icon icon={CheckGlyph} size="xsm" color="inherit" /> : undefined);
  const handleClick = menuContext ? () => menuContext.selectRow(onClick, keepOpen) : onClick;
  return (
    <button
      ref={buttonRef}
      type="button"
      role={role}
      aria-checked={checked}
      aria-haspopup={ariaHasPopup}
      aria-expanded={ariaExpanded}
      data-clip-action={dataClipAction}
      disabled={disabled}
      onClick={handleClick}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onKeyDown={onKeyDown}
      className={'flex w-full items-center gap-2 rounded-sm px-2 text-left type-caption outline-none transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 ' + (density === 'compact' ? 'h-7 ' : 'h-8 ') + (active ? 'bg-muted ' : 'interactive-surface ') + (destructive ? 'text-danger' : 'text-foreground')}
    >
      <span className={destructive ? 'text-danger' : 'text-muted-foreground'}><Icon icon={icon} size="xsm" color="inherit" /></span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {resolvedTrailing && <span className={checked ? 'text-primary' : 'text-muted-foreground'}>{resolvedTrailing}</span>}
    </button>
  );
}
