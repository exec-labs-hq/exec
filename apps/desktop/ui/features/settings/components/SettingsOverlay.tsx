import { useEffect } from 'react';

import type { NotificationView } from '../../notifications/model/notification-types.js';
import type { SettingsTab } from '../model/routes.js';
import { SettingsNavigation } from './SettingsNavigation.js';
import { SettingsSectionContent } from './SettingsSectionContent.js';

function hasOpenModal(): boolean {
  return [...document.querySelectorAll<HTMLElement>('dialog, [role="dialog"], [role="alertdialog"]')]
    .some((element) => {
      // Native dialogs remain mounted with their role after close().
      if (element instanceof HTMLDialogElement) return element.open;
      const style = getComputedStyle(element);
      return !element.hidden && style.display !== 'none'
        && style.visibility !== 'hidden' && style.visibility !== 'collapse'
        && element.getClientRects().length > 0;
    });
}

export interface SettingsOverlayProps {
  /** Keeps the full-window surface unmounted outside Settings routes. */
  visible?: boolean;
  activeTab: SettingsTab;
  route?: string;
  onTabChange: (tab: SettingsTab) => void;
  onClose?: () => void;
  onNavigate?: (route: string) => void;
  onOpenNotification?: (view: NotificationView) => void;
}

/** Full-window Settings composition. Workspace remains mounted beneath this overlay. */
export function SettingsOverlay({
  visible = true,
  activeTab,
  route,
  onTabChange,
  onClose,
  onNavigate,
  onOpenNotification,
}: SettingsOverlayProps): React.JSX.Element | null {
  useEffect(() => {
    if (!visible || !onClose) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (hasOpenModal()) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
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
    <div className="fixed inset-0 z-[70] pt-9" role="region" aria-label="Settings">
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground">
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <SettingsNavigation activeTab={activeTab} onTabChange={onTabChange} />
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
            <div
              id="settings-tabpanel"
              role="tabpanel"
              aria-labelledby={`settings-tab-${activeTab}`}
              className="mx-auto w-full max-w-[880px] px-8 pb-10 pt-5 has-[[data-settings-fill]]:flex has-[[data-settings-fill]]:h-full has-[[data-settings-fill]]:max-w-none has-[[data-settings-fill]]:flex-col has-[[data-settings-fill]]:pb-6"
            >
              <SettingsSectionContent activeTab={activeTab} route={route} onOpenNotification={handleOpenNotification} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
