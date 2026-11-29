import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { MoreGlyph } from '../../../components/icons/index.js';

export interface MenuItem {
  id: string;
  label: string;
  description?: string;
  glyph?: IconType;
  destructive?: boolean;
  onSelect: () => void;
}

export function OverflowMenu({ label, items, disabled = false }: { label: string; items: MenuItem[]; disabled?: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        className="flex h-8 w-8 items-center justify-center rounded-sm border border-border bg-card/70 text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        onClick={() => { if (!disabled) setOpen((value) => !value); }}
      >
        <Icon icon={MoreGlyph} size="xsm" color="inherit" />
      </button>
      {open && !disabled && <LoopMenu items={items} anchor={anchor} label={label} onClose={() => setOpen(false)} />}
    </>
  );
}

function LoopMenu({ items, anchor, label, onClose }: {
  items: MenuItem[];
  anchor: React.RefObject<HTMLElement | null>;
  label: string;
  onClose: () => void;
}): React.JSX.Element {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const close = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !anchor.current?.contains(target)) onClose();
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [anchor, onClose]);

  const box = anchor.current?.getBoundingClientRect();
  return createPortal(
    <div
      ref={menu}
      role="menu"
      aria-label={label}
      className="fixed z-[80] overflow-hidden rounded-card border border-border bg-card p-1 shadow-floating"
      style={{ width: 200, top: (box?.bottom ?? 0) + 6, left: Math.max(8, (box?.right ?? 208) - 200) }}
      onKeyDown={(event) => {
        const entries = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
        const index = entries.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === 'Escape') {
          event.preventDefault();
          onClose();
          anchor.current?.focus();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const delta = event.key === 'ArrowDown' ? 1 : -1;
          entries[(index + delta + entries.length) % entries.length]?.focus();
        }
      }}
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className={`flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left outline-none transition-colors duration-(--duration-fast) interactive-surface ${item.destructive ? 'text-destructive' : 'text-foreground'}`}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
        >
          {item.glyph && <span className="mt-0.5 flex shrink-0 text-muted-foreground"><Icon icon={item.glyph} size="xsm" color="inherit" /></span>}
          <span className="min-w-0">
            <span className="block text-[12px]">{item.label}</span>
            {item.description && <span className="mt-0.5 block text-[11px] text-muted-foreground">{item.description}</span>}
          </span>
        </button>
      ))}
    </div>,
    document.body,
  );
}
