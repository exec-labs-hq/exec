import { useId, useState, type ReactNode } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';

/** Workspace-style disclosure keeps editors mounted while their section is folded. */
export function PanelDisclosure({
  title,
  icon,
  children,
  defaultOpen = false,
  open,
  onToggle,
  description,
  nested = false,
  divided = true,
}: {
  title: string;
  icon?: IconType;
  children: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onToggle?: () => void;
  description?: string;
  nested?: boolean;
  divided?: boolean;
}): React.JSX.Element {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isOpen = open ?? uncontrolledOpen;
  const id = useId();
  return (
    <section
      className={
        nested
          ? '-mx-2.5 border-t border-border'
          : divided
            ? 'border-t border-border'
            : ''
      }
    >
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={id}
        onClick={() => {
          if (onToggle) onToggle();
          else setUncontrolledOpen((value) => !value);
        }}
        className="flex h-7 w-full cursor-pointer items-center gap-1.5 px-2.5 text-left text-xs font-medium text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex size-3.5 shrink-0 items-center justify-center">
          <Icon icon={isOpen ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
        {icon && <Icon icon={icon} size="xsm" color="inherit" />}
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {description && (
          <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-pill bg-muted px-1.5 tabular-nums type-micro text-muted-foreground">
            {description}
          </span>
        )}
      </button>
      <div id={id} hidden={!isOpen} className="px-2.5 pb-2.5 pt-1">
        {children}
      </div>
    </section>
  );
}
