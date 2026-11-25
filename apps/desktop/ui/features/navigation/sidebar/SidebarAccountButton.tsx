import { Icon } from '@astryxdesign/core/Icon';
import { useUser } from '@clerk/react';
import { useRef, useState } from 'react';

import { ChevronDownGlyph, ProfileGlyph } from '../../../components/icons/index.js';
import type { MenuPosition } from '../../../components/menu/PopoverMenu.js';
import { useOrganization } from '../../../organization/OrganizationProvider.js';
import { AccountPopoverMenu } from './AccountPopoverMenu.js';
import type { SidebarShortcuts } from './model.js';

/** Account and workspace identity control in the expanded sidebar footer. */
export function SidebarAccountButton({
  onOpenSettings,
  shortcuts,
}: {
  onOpenSettings?: () => void;
  shortcuts?: SidebarShortcuts;
}): React.JSX.Element {
  const { user } = useUser();
  const { active } = useOrganization();
  const [target, setTarget] = useState<MenuPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const name = user?.fullName ?? user?.username ?? user?.primaryEmailAddress?.emailAddress ?? 'Account';
  const open = target !== null;

  return (
    <div className="relative w-full">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        data-testid="account-menu-trigger"
        aria-expanded={open}
        onClick={() =>
          setTarget((current) => {
            if (current) return null;
            const rect = triggerRef.current?.getBoundingClientRect();
            return { x: rect?.left ?? 8, y: (rect?.top ?? 8) - 6 };
          })
        }
        title={`${active?.name ?? 'Workspace'} - ${name}`}
        className="group/account flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-sm px-1.5 text-left transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {user?.imageUrl ? (
          <img src={user.imageUrl} alt="" aria-hidden="true" className="size-6 shrink-0 rounded-pill border border-border object-cover" />
        ) : (
          <span className="flex size-6 shrink-0 items-center justify-center rounded-pill bg-muted text-icon-secondary">
            <Icon icon={ProfileGlyph} size="xsm" color="inherit" />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium leading-4 text-foreground">{active?.name ?? 'Workspace'}</span>
          <span className="block truncate text-[11px] leading-3.5 text-muted-foreground">{name}</span>
        </span>
        <span aria-hidden="true" className={`shrink-0 text-icon-secondary transition-transform duration-(--duration-fast) ${open ? 'rotate-180' : ''}`}>
          <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
        </span>
      </button>
      {target && (
        <AccountPopoverMenu
          target={target}
          triggerRef={triggerRef}
          onDismiss={() => setTarget(null)}
          onOpenSettings={onOpenSettings}
          shortcuts={shortcuts}
        />
      )}
    </div>
  );
}
