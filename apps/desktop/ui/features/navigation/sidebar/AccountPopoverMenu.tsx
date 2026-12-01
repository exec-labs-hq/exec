import { useRef } from 'react';

import { useAppUser } from '../../../platform/auth/useAppUser.js';
import { isOssMode } from '../../../platform/oss/oss-mode.js';
import { MenuDivider, PopoverMenu, type MenuPosition } from '../../../components/menu/PopoverMenu.js';
import { ResourceSummary } from '../../resources/public.js';
import type { SidebarShortcuts } from './model.js';
import { buildAccountActions, type AccountAction } from './model/account-actions.js';
import { SidebarAccountActionRow } from './SidebarAccountActionRow.js';

const ACTION_GROUPS: readonly AccountAction['group'][] = ['go', 'preferences'];
const ACCOUNT_MENU_WIDTH = 248;

/** Shared portaled Account menu used by expanded and collapsed rail triggers. */
export function AccountPopoverMenu({
  target,
  triggerRef,
  onDismiss,
  onOpenSettings,
  shortcuts,
}: {
  target: MenuPosition | null;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  onDismiss: () => void;
  onOpenSettings?: () => void;
  shortcuts?: SidebarShortcuts;
}): React.JSX.Element | null {
  const { user } = useAppUser();
  const oss = isOssMode();
  const resourcePanelRef = useRef<HTMLElement | null>(null);
  const name = oss
    ? (user?.fullName ?? 'Local workspace')
    : (user?.fullName ?? user?.username ?? user?.primaryEmailAddress?.emailAddress ?? 'Account');
  const subtitle = oss
    ? 'Open-source mode'
    : (user?.primaryEmailAddress?.emailAddress ?? null);
  const actions = buildAccountActions({ shortcuts, onOpenSettings });

  return (
    <PopoverMenu
      target={target}
      width={ACCOUNT_MENU_WIDTH}
      ariaLabel="Account"
      placement="above"
      trigger={() => triggerRef.current}
      additionalSafeNodes={() => [resourcePanelRef.current]}
      onDismiss={onDismiss}
      header={
        <div className="px-2 pb-2 pt-1.5">
          <p className="truncate text-[13px] font-medium text-foreground">{name}</p>
          {subtitle && <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{subtitle}</p>}
        </div>
      }
      footer={
        shortcuts ? (
          <>
            <MenuDivider />
            <ResourceSummary panelRef={resourcePanelRef} />
          </>
        ) : undefined
      }
    >
      {ACTION_GROUPS.map((group) => {
        const rows = actions.filter((action) => action.group === group);
        if (rows.length === 0) return null;
        return (
          <div key={group}>
            <MenuDivider />
            {rows.map((action) => (
              <SidebarAccountActionRow key={action.id} action={action} />
            ))}
          </div>
        );
      })}
    </PopoverMenu>
  );
}
