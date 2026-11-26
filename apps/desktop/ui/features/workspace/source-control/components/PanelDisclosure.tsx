import { useId, useState, type ReactNode } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';
import { cardClass, cardHeaderClass } from './SourceControlControls.js';

/** Workspace-style disclosure keeps editors mounted while their section is folded. */
export function PanelDisclosure({
  title,
  icon,
  children,
  defaultOpen = false,
  open,
  onToggle,
  description,
  trailing,
  nested = false,
}: {
  title: string;
  icon?: IconType;
  children: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onToggle?: () => void;
  description?: string | number;
  trailing?: ReactNode;
  nested?: boolean;
}): React.JSX.Element {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isOpen = open ?? uncontrolledOpen;
  const id = useId();
  return (
    <section
      className={
        nested
          ? 'overflow-hidden rounded-compact-control border border-border bg-background/40'
          : cardClass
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
        className={cardHeaderClass}
      >
        <span className="flex size-3.5 shrink-0 items-center justify-center">
          <Icon icon={isOpen ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
        {icon && <Icon icon={icon} size="xsm" color="inherit" />}
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {trailing}
        {description !== undefined && description !== '' && (
          <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-pill bg-muted px-1.5 tabular-nums type-micro text-muted-foreground">
            {description}
          </span>
        )}
      </button>
      <div id={id} hidden={!isOpen} className="border-t border-border px-2.5 py-2">
        {children}
      </div>
    </section>
  );
}
