import { Icon } from '@astryxdesign/core/Icon';
import { useUser } from '@clerk/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useClerkAccountProfile } from '../../../platform/clerk/clerk-account-ui.js';
import { useOrganization } from '../../../organization/OrganizationProvider.js';
import { CheckGlyph, ChevronDownGlyph, ProfileGlyph, SettingsGlyph } from '../../../components/icons/index.js';
import { showErrorToast } from '../../../components/toast.js';

/** Account and workspace identity control, with its keyboard-operable menu. */
export function SidebarAccountButton({ onOpenSettings }: { onOpenSettings?: () => void }): React.JSX.Element {
  const { user } = useUser();
  const { openUserProfile } = useClerkAccountProfile();
  const { active, memberships, activate } = useOrganization();
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(0);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const name = user?.fullName ?? user?.username ?? user?.primaryEmailAddress?.emailAddress ?? 'Account';
  const email = user?.primaryEmailAddress?.emailAddress ?? null;
  const itemCount = memberships.length + 2;

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const activeIndex = memberships.findIndex((membership) => membership.id === active?.id);
    setFocused(Math.max(0, activeIndex));
  }, [active?.id, memberships, open]);

  useEffect(() => {
    if (open) itemRefs.current[focused]?.focus();
  }, [focused, open]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      close(false);
    };
    window.addEventListener('pointerdown', dismiss);
    return () => window.removeEventListener('pointerdown', dismiss);
  }, [close, open]);

  const choose = (index: number): void => {
    if (index < memberships.length) {
      const membership = memberships[index];
      close(true);
      if (membership && membership.id !== active?.id) void activate(membership.id);
      return;
    }
    close(false);
    if (index === memberships.length) {
      if (onOpenSettings) onOpenSettings();
      return;
    }
    try {
      void Promise.resolve(openUserProfile()).catch(() => {
        showErrorToast("Couldn't open account settings. Try again.", 'account:profile');
      });
    } catch {
      showErrorToast("Couldn't open account settings. Try again.", 'account:profile');
    }
  };

  const onKeyDown = (event: React.KeyboardEvent): void => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setFocused((current) => Math.min(itemCount - 1, current + 1));
        return;
      case 'ArrowUp':
        event.preventDefault();
        setFocused((current) => Math.max(0, current - 1));
        return;
      case 'Home':
        event.preventDefault();
        setFocused(0);
        return;
      case 'End':
        event.preventDefault();
        setFocused(itemCount - 1);
        return;
      case 'Escape':
        event.preventDefault();
        close(true);
        return;
      case 'Enter':
      case ' ':
        event.preventDefault();
        choose(focused);
        return;
      default:
    }
  };

  return (
    <div className="relative w-full">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        title={`${active?.name ?? 'Workspace'} · ${name}`}
        className="group/account flex h-10 w-full min-w-0 cursor-pointer items-center gap-2 rounded-sm px-1.5 text-left transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none"
      >
        {user?.imageUrl ? <img src={user.imageUrl} alt="" aria-hidden="true" className="size-6 shrink-0 rounded-pill border border-border object-cover" /> : (
          <span className="flex size-6 shrink-0 items-center justify-center rounded-pill bg-muted text-icon-secondary"><Icon icon={ProfileGlyph} size="xsm" color="inherit" /></span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium leading-4 text-foreground">{active?.name ?? 'Workspace'}</span>
          <span className="block truncate text-[11px] leading-3.5 text-muted-foreground">{name}</span>
        </span>
        <span aria-hidden="true" className={`shrink-0 text-icon-secondary transition-transform duration-(--duration-fast) ${open ? 'rotate-180' : ''}`}><Icon icon={ChevronDownGlyph} size="xsm" color="inherit" /></span>
      </button>
      {open && (
        <div ref={menuRef} role="menu" aria-label="Account and workspace" tabIndex={-1} onKeyDown={onKeyDown} className="absolute bottom-[calc(100%+6px)] left-0 z-40 w-full overflow-hidden rounded-card border border-border bg-card p-1 shadow-floating focus:outline-none">
          <div className="px-2 pb-2 pt-1.5"><p className="truncate text-[13px] font-medium text-foreground">{name}</p>{email && <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{email}</p>}</div>
          <div className="border-t border-border pt-1">
            <p className="px-2 py-1 type-hint text-muted-foreground">Workspace</p>
            <div className="max-h-48 overflow-y-auto">
              {memberships.map((membership, index) => {
                const current = membership.id === active?.id;
                return <button key={membership.id} ref={(node) => { itemRefs.current[index] = node; }} type="button" role="menuitemradio" aria-checked={current} tabIndex={focused === index ? 0 : -1} onFocus={() => setFocused(index)} onClick={() => choose(index)} className={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground ${focused === index ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}>
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-muted text-[10px] font-medium uppercase text-foreground">{membership.name.slice(0, 1)}</span>
                  <span className="min-w-0 flex-1 truncate">{membership.name}</span>
                  <span className="type-hint shrink-0 normal-case tracking-normal text-muted-foreground">{membership.current_role === 'org:admin' ? 'Admin' : 'Member'}</span>
                  <span className={`flex w-3 shrink-0 ${current ? 'text-foreground' : 'text-transparent'}`} aria-hidden="true"><Icon icon={CheckGlyph} size="xsm" color="inherit" /></span>
                </button>;
              })}
            </div>
          </div>
          <div className="mt-1 border-t border-border pt-1">
            <button ref={(node) => { itemRefs.current[memberships.length] = node; }} type="button" role="menuitem" tabIndex={focused === memberships.length ? 0 : -1} onFocus={() => setFocused(memberships.length)} onClick={() => choose(memberships.length)} className={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground ${focused === memberships.length ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}><Icon icon={SettingsGlyph} size="xsm" color="inherit" />Settings</button>
            <button ref={(node) => { itemRefs.current[memberships.length + 1] = node; }} type="button" role="menuitem" tabIndex={focused === memberships.length + 1 ? 0 : -1} onFocus={() => setFocused(memberships.length + 1)} onClick={() => choose(memberships.length + 1)} className={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground ${focused === memberships.length + 1 ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}><Icon icon={ProfileGlyph} size="xsm" color="inherit" />Account settings</button>
          </div>
        </div>
      )}
    </div>
  );
}
