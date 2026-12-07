import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useRef, useState } from 'react';

import { useAppUser } from '../../../platform/auth/useAppUser.js';
import { useAppUpdateBadge } from '../../../platform/tauri/updater.js';

import { ProfileGlyph } from '../../../components/icons/index.js';
import type { MenuPosition } from '../../../components/menu/PopoverMenu.js';
import { AccountPopoverMenu } from './AccountPopoverMenu.js';
import { ACTION_ROW_COLLAPSED, type SidebarShortcuts } from './model.js';
import { UpdateDot } from './UpdateDot.js';

/** Collapsed 52px rail account trigger: opens the portaled AccountPopoverMenu directly in 1 click. */
export function SidebarCollapsedAccount({
  onOpenSettings,
  shortcuts,
}: {
  onOpenSettings?: () => void;
  shortcuts?: SidebarShortcuts;
}): React.JSX.Element {
  const { user } = useAppUser();
  const hasUpdate = useAppUpdateBadge();
  const [target, setTarget] = useState<MenuPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const open = target !== null;

  return (
    <>
      <Tooltip content="Account and settings" placement="end" hasHoverIndication={false} isOpen={open ? false : undefined}>
        <button
          ref={triggerRef}
          type="button"
          aria-label={hasUpdate ? 'Account and settings, update available' : 'Account and settings'}
          aria-haspopup="menu"
          aria-expanded={open}
          data-testid="account-menu-trigger"
          className={`${ACTION_ROW_COLLAPSED} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
          onClick={() =>
            setTarget((current) => {
              if (current) return null;
              const rect = triggerRef.current?.getBoundingClientRect();
              return { x: rect?.left ?? 8, y: (rect?.top ?? 8) - 6 };
            })
          }
        >
          {user?.imageUrl ? (
            <img src={user.imageUrl} alt="" aria-hidden="true" className="size-6 rounded-pill border border-border object-cover" />
          ) : (
            <Icon icon={ProfileGlyph} size="sm" color="inherit" />
          )}
          {hasUpdate && <UpdateDot />}
        </button>
      </Tooltip>
      {target && (
        <AccountPopoverMenu
          target={target}
          triggerRef={triggerRef}
          onDismiss={() => setTarget(null)}
          onOpenSettings={onOpenSettings}
          shortcuts={shortcuts}
        />
      )}
    </>
  );
}
