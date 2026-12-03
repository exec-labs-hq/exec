import { useEffect, useRef } from 'react';

import type { NotificationView } from '../../notifications/public.js';
import type { SettingsTab } from '../model/routes.js';
import { SettingsSectionContent } from './SettingsSectionContent.js';

function isElementVisible(element: HTMLElement, win: Window): boolean {
  const style = win.getComputedStyle(element);
  return !element.hidden && style.display !== 'none'
    && style.visibility !== 'hidden' && style.visibility !== 'collapse';
}

function hasOpenModal(doc: Document, win: Window): boolean {
  return [...doc.querySelectorAll<HTMLElement>('dialog, [role="dialog"], [role="alertdialog"]')]
    .some((element) => {
      if (element instanceof HTMLDialogElement) return element.open;
      return isElementVisible(element, win) && element.getClientRects().length > 0;
    });
}

function hasOpenMenuOrPopover(doc: Document, win: Window): boolean {
  if (
    [...doc.querySelectorAll<HTMLElement>('[role="menu"], [role="listbox"]')]
      .some((el) => isElementVisible(el, win) && el.getClientRects().length > 0)
  ) {
    return true;
  }
  try {
    if (doc.querySelector('[popover="auto"]:popover-open:not([role="tooltip"])') !== null) return true;
  } catch {
    // Non-native DOM environments may not support :popover-open selector syntax.
  }
  return false;
}

export interface SettingsOverlayProps {
  /** Keeps the full-window surface unmounted outside Settings routes. */
  visible?: boolean;
  activeTab: SettingsTab;
  userId?: string | null;
  route?: string;
  onClose?: () => void;
  onNavigate?: (route: string) => void;
  onOpenNotification?: (view: NotificationView) => void;
}

/**
 * Settings content pane. It fills the main column; the section list lives in the
 * sidebar (SettingsNavigation). Workspace remains mounted beneath this overlay.
 */
export function SettingsOverlay({
  visible = true,
  activeTab,
  userId,
  route,
  onClose,
  onNavigate,
  onOpenNotification,
}: SettingsOverlayProps): React.JSX.Element | null {
  const overlayRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!visible || !onClose) return;
    const doc = overlayRef.current?.ownerDocument ?? document;
    const win = doc.defaultView ?? window;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (
        event.target instanceof Element
        && event.target.closest('input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, select, [contenteditable="true"]') !== null
      ) {
        return;
      }
      if (hasOpenModal(doc, win) || hasOpenMenuOrPopover(doc, win)) return;
      onClose();
    };
    win.addEventListener('keydown', onKey);
    return () => win.removeEventListener('keydown', onKey);
  }, [visible, onClose]);

  const handleOpenNotification = (view: NotificationView): void => {
    if (onOpenNotification) {
      onOpenNotification(view);
      return;
    }
    if (view.action) {
      onClose?.();
      onNavigate?.(view.action.route);
    }
  };

  if (!visible) return null;

  return (
    <div ref={overlayRef} className="absolute inset-0 z-[70] bg-background" role="region" aria-label="Settings">
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground">
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
            <div
              id="settings-tabpanel"
              role="tabpanel"
              aria-labelledby={`settings-tab-${activeTab}`}
              className="mx-auto w-full max-w-[880px] px-8 pb-10 pt-5 has-[[data-settings-fill]]:flex has-[[data-settings-fill]]:h-full has-[[data-settings-fill]]:max-w-none has-[[data-settings-fill]]:flex-col has-[[data-settings-fill]]:pb-6"
            >
              <SettingsSectionContent activeTab={activeTab} userId={userId} route={route} onNavigate={onNavigate} onOpenNotification={handleOpenNotification} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
