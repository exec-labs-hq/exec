import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isToastInteraction } from '../toast.js';

const VIEWPORT_MARGIN = 8;

export interface MenuPosition { x: number; y: number }
export interface PopoverMenuActions { selectRow: (onClick: () => void, keepOpen?: boolean) => void }
export const PopoverMenuContext = createContext<PopoverMenuActions | null>(null);

function enabledMenuItems(menu: HTMLDivElement): HTMLButtonElement[] {
  return Array.from(menu.querySelectorAll<HTMLButtonElement>(
    '[role="menuitem"]:not([disabled]),[role="menuitemradio"]:not([disabled]),[role="menuitemcheckbox"]:not([disabled])',
  ));
}

export function usePopoverMenu({
  target, width, preferredPlacement, trigger, onDismiss, additionalSafeNodes,
}: {
  target: MenuPosition | null;
  width: number;
  preferredPlacement: 'below' | 'above';
  trigger: () => HTMLElement | null;
  onDismiss: () => void;
  additionalSafeNodes?: () => (HTMLElement | null)[];
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const refs = useRef({ trigger, onDismiss, additionalSafeNodes });
  refs.current = { trigger, onDismiss, additionalSafeNodes };
  const pendingRestoreRef = useRef(false);
  const lastMenuNodeRef = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState<MenuPosition | null>(null);
  const isOpen = target !== null;
  const doc = trigger()?.ownerDocument ?? document;
  const win = doc.defaultView ?? window;

  const restoreTriggerIfUnmoved = useCallback((menuNode: HTMLDivElement | null) => {
    const active = doc.activeElement;
    if (!active || active === doc.body || menuNode?.contains(active)) {
      refs.current.trigger()?.focus();
    }
  }, [doc]);

  useLayoutEffect(() => {
    if (!target || !menuRef.current) { setPlacement(null); return; }
    const height = menuRef.current.getBoundingClientRect().height;
    const rawTop = preferredPlacement === 'above' ? target.y - height : target.y;
    const left = Math.max(VIEWPORT_MARGIN, Math.min(target.x, win.innerWidth - width - VIEWPORT_MARGIN));
    const top = Math.max(VIEWPORT_MARGIN, Math.min(rawTop, win.innerHeight - height - VIEWPORT_MARGIN));
    setPlacement((current) => (current?.x === left && current.y === top ? current : { x: left, y: top }));
  }, [preferredPlacement, target, width, win]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    lastMenuNodeRef.current = menuRef.current;
    return () => {
      if (!pendingRestoreRef.current) return;
      pendingRestoreRef.current = false;
      restoreTriggerIfUnmoved(lastMenuNodeRef.current);
    };
  }, [isOpen, restoreTriggerIfUnmoved]);

  useEffect(() => {
    if (!isOpen) return;
    const dismissOutside = (event: PointerEvent): void => {
      if (isToastInteraction(event)) return;
      const node = event.target as Node;
      if (menuRef.current?.contains(node) || refs.current.trigger()?.contains(node)) return;
      if ((refs.current.additionalSafeNodes?.() ?? []).some((el) => el?.contains(node))) return;
      pendingRestoreRef.current = false;
      refs.current.onDismiss();
    };
    const dismissOnResize = (): void => { pendingRestoreRef.current = false; refs.current.onDismiss(); };
    win.addEventListener('pointerdown', dismissOutside);
    win.addEventListener('resize', dismissOnResize);
    return () => {
      win.removeEventListener('pointerdown', dismissOutside);
      win.removeEventListener('resize', dismissOnResize);
    };
  }, [isOpen, win]);

  useEffect(() => {
    if (!isOpen || !menuRef.current) return;
    const items = enabledMenuItems(menuRef.current);
    const checked = items.find((item) => item.getAttribute('aria-checked') === 'true');
    (checked ?? items[0])?.focus();
  }, [isOpen]);

  const selectRow = useCallback((onClick: () => void, keepOpen?: boolean) => {
    if (keepOpen === true) { pendingRestoreRef.current = false; onClick(); return; }
    if (keepOpen === false) {
      const menuNode = menuRef.current;
      pendingRestoreRef.current = true;
      lastMenuNodeRef.current = menuNode;
      refs.current.onDismiss();
      onClick();
      restoreTriggerIfUnmoved(menuNode);
      return;
    }
    onClick();
  }, [restoreTriggerIfUnmoved]);

  const onClickCapture = (event: React.MouseEvent<HTMLDivElement>): void => {
    if ((event.target as Element | null)?.closest?.('[role^="menuitem"]')) {
      pendingRestoreRef.current = true;
      lastMenuNodeRef.current = menuRef.current;
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      const menuNode = menuRef.current;
      pendingRestoreRef.current = true;
      refs.current.onDismiss();
      restoreTriggerIfUnmoved(menuNode);
      return;
    }
    const items = menuRef.current ? enabledMenuItems(menuRef.current) : [];
    if (items.length === 0) return;
    const idx = items.indexOf(doc.activeElement as HTMLButtonElement);
    if (event.key === 'Tab') {
      event.preventDefault();
      const next = idx < 0 ? (event.shiftKey ? items.length - 1 : 0) : (idx + (event.shiftKey ? -1 : 1) + items.length) % items.length;
      items[next]?.focus();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      if (idx >= 0) { event.preventDefault(); items[idx]?.click(); }
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Home') items[0]?.focus();
    else if (event.key === 'End') items.at(-1)?.focus();
    else if (event.key === 'ArrowDown') items[(idx + 1 + items.length) % items.length]?.focus();
    else items[((idx < 0 ? 0 : idx) - 1 + items.length) % items.length]?.focus();
  };

  const fallback = target ? { x: Math.max(VIEWPORT_MARGIN, Math.min(target.x, win.innerWidth - width - VIEWPORT_MARGIN)), y: Math.max(VIEWPORT_MARGIN, target.y) } : null;
  return { menuRef, position: placement ?? fallback, onKeyDown, onClickCapture, selectRow, doc };
}
