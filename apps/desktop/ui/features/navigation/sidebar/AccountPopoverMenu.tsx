import { useUser } from '@clerk/react';
import { useRef } from 'react';

import { MenuDivider, PopoverMenu, type MenuPosition } from '../../../components/menu/PopoverMenu.js';
import { showErrorToast } from '../../../components/toast.js';
import { useClerkAccountProfile } from '../../../platform/clerk/clerk-account-ui.js';
import { ResourceSummary } from '../../resources/public.js';
import type { SidebarShortcuts } from './model.js';
import { buildAccountActions, type AccountAction } from './model/account-actions.js';
import { SidebarAccountActionRow } from './SidebarAccountActionRow.js';

const ACTION_GROUPS: readonly AccountAction['group'][] = ['go', 'preferences', 'account'];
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
  const { user } = useUser();
  const { openUserProfile } = useClerkAccountProfile();
  const resourcePanelRef = useRef<HTMLElement | null>(null);
  const name = user?.fullName ?? user?.username ?? user?.primaryEmailAddress?.emailAddress ?? 'Account';
  const email = user?.primaryEmailAddress?.emailAddress ?? null;

  const openProfile = (): void => {
    const failed = (): void => {
      showErrorToast("Couldn't open account settings. Try again.", 'account:profile');
    };
    try {
      void Promise.resolve(openUserProfile()).catch(failed);
    } catch {
      failed();
    }
  };
  const actions = buildAccountActions({ shortcuts, onOpenSettings, onOpenProfile: openProfile });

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
          {email && <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{email}</p>}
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
