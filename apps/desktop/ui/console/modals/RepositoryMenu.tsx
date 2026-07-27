import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '@astryxdesign/core/Icon';
import { FolderGlyph, GitHubGlyph, ScaffoldGlyph } from '../../shared/icons.js';

export type RepositoryAction = 'open' | 'github' | 'quick-start';

interface RepositoryMenuProps {
  open: boolean;
  onClose: () => void;
  onSelect: (action: RepositoryAction) => void;
  anchorRef: React.RefObject<HTMLElement | null>;
}

const actions = [
  { id: 'quick-start', label: 'Start from scratch', icon: ScaffoldGlyph },
  { id: 'github', label: 'Clone from GitHub', icon: GitHubGlyph },
  { id: 'open', label: 'Open Repository', icon: FolderGlyph },
] as const;

/** Anchored Repositorys menu. Arrow keys move through rows; Escape returns focus
 * to the `+` trigger, matching native menu behavior. */
export function RepositoryMenu({ open, onClose, onSelect, anchorRef }: RepositoryMenuProps): React.JSX.Element | null {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const closeOnOutsideClick = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !anchorRef.current?.contains(target)) onClose();
    };
    window.addEventListener('pointerdown', closeOnOutsideClick);
    return () => window.removeEventListener('pointerdown', closeOnOutsideClick);
  }, [anchorRef, onClose, open]);

  if (!open) return null;

  const anchor = anchorRef.current?.getBoundingClientRect();
  const menuWidth = 224;
  const left = anchor
    ? Math.max(8, Math.min(anchor.left - 12, window.innerWidth - menuWidth - 8))
    : 8;
  const top = anchor ? anchor.bottom + 6 : 8;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label="Add repository"
      className="fixed z-[80] w-56 overflow-hidden rounded-card border border-border bg-card p-1.5 shadow-floating"
      style={{ left, top }}
      onKeyDown={(event) => {
        const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === 'Escape') {
          event.preventDefault();
          onClose();
          anchorRef.current?.focus();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const delta = event.key === 'ArrowDown' ? 1 : -1;
          items[(index + delta + items.length) % items.length]?.focus();
        } else if (event.key === 'Home') {
          event.preventDefault();
          items[0]?.focus();
        } else if (event.key === 'End') {
          event.preventDefault();
          items.at(-1)?.focus();
        }
      }}
    >
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          role="menuitem"
          className="flex h-9 w-full items-center gap-2.5 rounded-sm px-2.5 text-left text-[13.5px] font-medium text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
          onClick={() => onSelect(action.id)}
        >
          <span className="text-muted-foreground">
            <Icon icon={action.icon} size="sm" color="inherit" />
          </span>
          {action.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}
