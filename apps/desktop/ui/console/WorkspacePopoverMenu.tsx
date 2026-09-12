/**
 * Shared anchored menu behavior for the workspace tab strip.
 *
 * Keeping dismissal, placement, and keyboard navigation in one place prevents
 * a small interaction difference in one menu from becoming a workspace bug.
 */
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const VIEWPORT_MARGIN = 8;

export interface WorkspaceMenuPosition {
  x: number;
  y: number;
}

/**
 * Arrow keys walk commands and single-choice rows alike: a menu that sets one
 * value from a set uses `menuitemradio`, and leaving it out of this query would
 * silently give that menu no keyboard navigation at all.
 */
function enabledItems(menu: HTMLDivElement): HTMLButtonElement[] {
  return Array.from(
    menu.querySelectorAll<HTMLButtonElement>(
      '[role="menuitem"]:not([disabled]),[role="menuitemradio"]:not([disabled])',
    ),
  );
}

export function WorkspacePopoverMenu({
  target,
  width,
  ariaLabel,
  trigger,
  onDismiss,
  additionalSafeNodes,
  children,
}: {
  target: WorkspaceMenuPosition | null;
  width: number;
  ariaLabel: string;
  /** Returns the control that opened this menu, if it is still mounted. */
  trigger: () => HTMLElement | null;
  onDismiss: () => void;
  additionalSafeNodes?: () => (HTMLElement | null)[];
  children: React.ReactNode;
}): React.JSX.Element | null {
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef(trigger);
  const dismissRef = useRef(onDismiss);
  const additionalSafeNodesRef = useRef(additionalSafeNodes);
  const [placement, setPlacement] = useState<WorkspaceMenuPosition | null>(null);
  triggerRef.current = trigger;
  dismissRef.current = onDismiss;
  additionalSafeNodesRef.current = additionalSafeNodes;

  useLayoutEffect(() => {
    if (!target || !menuRef.current) {
      setPlacement(null);
      return;
    }
    const height = menuRef.current.getBoundingClientRect().height;
    const left = Math.max(VIEWPORT_MARGIN, Math.min(target.x, window.innerWidth - width - VIEWPORT_MARGIN));
    const top = Math.max(VIEWPORT_MARGIN, Math.min(target.y, window.innerHeight - height - VIEWPORT_MARGIN));
    setPlacement((current) => current?.x === left && current.y === top ? current : { x: left, y: top });
  }, [target, width]);

  useEffect(() => {
    if (!target) return;
    const dismissOutside = (event: PointerEvent): void => {
      const node = event.target as Node;
      if (menuRef.current?.contains(node) || triggerRef.current()?.contains(node)) return;
      const additional = additionalSafeNodesRef.current?.() ?? [];
      if (additional.some((el) => el?.contains(node))) return;
      dismissRef.current();
    };
    const dismissOnResize = (): void => dismissRef.current();
    window.addEventListener('pointerdown', dismissOutside);
    // The menu is fixed to the viewport. Scrolling inside it, or a tiny
    // trackpad gesture over the workspace, does not invalidate that placement
    // and must not be mistaken for an outside dismissal.
    window.addEventListener('resize', dismissOnResize);
    return () => {
      window.removeEventListener('pointerdown', dismissOutside);
      window.removeEventListener('resize', dismissOnResize);
    };
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const frame = window.requestAnimationFrame(() => {
      const menu = menuRef.current;
      if (!menu) return;
      const items = enabledItems(menu);
      // A menu that holds a current value opens on that value, the way a
      // platform menu does. A command menu has no checked row and opens on its
      // first action as before.
      const checked = items.find((item) => item.getAttribute('aria-checked') === 'true');
      (checked ?? items[0])?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [target]);

  if (!target) return null;

  const dismissAndRestoreFocus = (): void => {
    onDismiss();
    window.requestAnimationFrame(() => triggerRef.current()?.focus());
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      dismissAndRestoreFocus();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const menu = menuRef.current;
    if (!menu) return;
    const items = enabledItems(menu);
    if (items.length === 0) return;
    event.preventDefault();
    const focusedIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Home') items[0]?.focus();
    else if (event.key === 'End') items.at(-1)?.focus();
    else if (event.key === 'ArrowDown') items[(focusedIndex + 1 + items.length) % items.length]?.focus();
    else items[(focusedIndex - 1 + items.length) % items.length]?.focus();
  };
  const fallback = {
    x: Math.max(VIEWPORT_MARGIN, Math.min(target.x, window.innerWidth - width - VIEWPORT_MARGIN)),
    y: Math.max(VIEWPORT_MARGIN, target.y),
  };
  const position = placement ?? fallback;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      className="fixed z-[90] max-h-[calc(100vh-16px)] overflow-y-auto rounded-card border border-border-strong bg-floating-panel p-1 shadow-floating"
      style={{ left: position.x, top: position.y, width }}
    >
      {children}
    </div>,
    document.body,
  );
}

export function WorkspaceMenuDivider(): React.JSX.Element {
  return <div role="separator" className="my-1 h-px bg-border" />;
}

export function WorkspaceMenuRow({
  label,
  icon,
  trailing,
  destructive = false,
  active = false,
  onClick,
  onMouseEnter,
  onMouseLeave,
  onKeyDown,
  buttonRef,
  ariaHasPopup,
  ariaExpanded,
}: {
  label: string;
  icon: IconType;
  trailing?: React.ReactNode;
  destructive?: boolean;
  active?: boolean;
  onClick: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  onKeyDown?: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
  buttonRef?: React.Ref<HTMLButtonElement>;
  ariaHasPopup?: 'menu' | boolean;
  ariaExpanded?: boolean;
}): React.JSX.Element {
  return (
    <button
      ref={buttonRef}
      type="button"
      role="menuitem"
      aria-haspopup={ariaHasPopup}
      aria-expanded={ariaExpanded}
      onClick={onClick}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onKeyDown={onKeyDown}
      className={
        'flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left type-caption outline-none transition-colors duration-(--duration-fast) ' +
        (active ? 'bg-muted ' : 'hover:bg-muted focus-visible:bg-muted ') +
        (destructive ? 'text-danger' : 'text-foreground')
      }
    >
      <span className={destructive ? 'text-danger' : 'text-muted-foreground'}>
        <Icon icon={icon} size="xsm" color="inherit" />
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing && <span className="text-muted-foreground">{trailing}</span>}
    </button>
  );
}
