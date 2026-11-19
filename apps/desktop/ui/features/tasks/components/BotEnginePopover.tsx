import type { ReactNode } from 'react';
import { Popover } from '@astryxdesign/core/Popover';

/** A compact prompt-style trigger with the dialog's focus and stacking behavior. */
export function BotEnginePopover({ label, open, onOpenChange, disabled, content, children, popup = 'listbox' }: {
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled: boolean;
  content: ReactNode;
  children: ReactNode;
  popup?: 'listbox' | 'dialog';
}): React.JSX.Element {
  return (
    <Popover role="none" placement="above" width="max-content" hasCloseButton={false}
      isOpen={open && !disabled} isEnabled={!disabled} onOpenChange={onOpenChange}
      content={content} style={{ padding: 0 }} className="min-w-0 overflow-hidden rounded-card">
      {trigger => (
        <button {...trigger} type="button" aria-haspopup={popup} aria-label={label} title={label} disabled={disabled}
          className={`flex h-6 min-w-0 max-w-48 items-center gap-1 rounded-sm px-1.5 type-caption text-foreground outline-none transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 ${open && !disabled ? 'bg-muted' : 'interactive-surface'}`}>
          {children}
        </button>
      )}
    </Popover>
  );
}
