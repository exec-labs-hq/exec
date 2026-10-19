import { Icon } from '@astryxdesign/core/Icon';

import { ChevronRightGlyph } from '../../../../components/icons/index.js';

interface SkillRowProps {
  title: string;
  description: string;
  status?: React.ReactNode;
  onOpen: () => void;
  actions?: React.ReactNode;
}

/** Skill title, status, and open action used by bundled and authored entries. */
export function SkillRow({ title, description, status, onOpen, actions }: SkillRowProps): React.JSX.Element {
  return (
    <div className="group flex items-center gap-2.5 px-3.5 py-3 transition-colors duration-(--duration-fast) interactive-surface">
      <button
        type="button"
        onClick={onOpen}
        className={`-my-3 -ml-3.5 flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-3 pl-3.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          actions ? '' : '-mr-3.5 pr-3.5'
        }`}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate type-caption font-medium text-foreground">{title}</span>
          <span className="block truncate type-hint normal-case tracking-normal text-muted-foreground">{description}</span>
        </span>
        {status}
        <span aria-hidden="true" className="flex shrink-0 text-muted-foreground transition-[color,transform] duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground">
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      </button>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </div>
  );
}
