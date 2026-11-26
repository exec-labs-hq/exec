import { Icon } from '@astryxdesign/core/Icon';
import { useUser } from '@clerk/react';
import { useRef } from 'react';

import { CheckGlyph } from '../../../components/icons/index.js';
import { MenuDivider, PopoverMenu, type MenuPosition } from '../../../components/menu/PopoverMenu.js';
import { showErrorToast } from '../../../components/toast.js';
import { useOrganization } from '../../../organization/OrganizationProvider.js';
import { useClerkAccountProfile } from '../../../platform/clerk/clerk-account-ui.js';
import { ResourceSummary } from '../../resources/public.js';
import type { SidebarShortcuts } from './model.js';
import { buildAccountActions, type AccountAction } from './model/account-actions.js';
import { SidebarAccountActionRow } from './SidebarAccountActionRow.js';

const ACTION_GROUPS: readonly AccountAction['group'][] = ['go', 'preferences', 'account'];
const ACCOUNT_MENU_WIDTH = 248;

/** Shared portaled Account and workspace menu used by expanded and collapsed rail triggers. */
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
  const { active, memberships, activate } = useOrganization();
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
      ariaLabel="Account and workspace"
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
      <MenuDivider />
      <p className="px-2 py-1 type-hint normal-case tracking-normal text-muted-foreground">Workspace</p>
      <div className="max-h-48 overflow-y-auto quiet-scrollbar">
        {memberships.map((membership) => {
          const current = membership.id === active?.id;
          return (
            <button
              key={membership.id}
              type="button"
              role="menuitemradio"
              aria-checked={current}
              onClick={() => {
                onDismiss();
                if (membership.id !== active?.id) void activate(membership.id);
              }}
              className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-muted text-[10px] font-medium uppercase text-foreground">
                {membership.name.slice(0, 1)}
              </span>
              <span className="min-w-0 flex-1 truncate">{membership.name}</span>
              <span className="type-hint shrink-0 normal-case tracking-normal text-muted-foreground">
                {membership.current_role === 'org:admin' ? 'Admin' : 'Member'}
              </span>
              <span className={`flex w-3 shrink-0 ${current ? 'text-foreground' : 'text-transparent'}`} aria-hidden="true">
                <Icon icon={CheckGlyph} size="xsm" color="inherit" />
              </span>
            </button>
          );
        })}
      </div>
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
