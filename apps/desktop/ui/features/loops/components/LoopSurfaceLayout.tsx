import { Icon } from '@astryxdesign/core/Icon';

import { ChevronLeftGlyph } from '../../../components/icons/index.js';

export const COLUMN = 'mx-auto w-full max-w-[920px] px-8';
export const NARROW_COLUMN = 'mx-auto w-full max-w-[880px] px-8';

export function LoopsScreen({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="h-full min-h-0 overflow-auto bg-background">
      <div className="flex min-h-full flex-col pb-14 pt-10">{children}</div>
    </div>
  );
}

export function LoopBackButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      className="-ml-2 inline-flex w-fit self-start items-center gap-1.5 rounded-sm px-2 py-1 text-[12.5px] font-medium text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:text-foreground"
    >
      <Icon icon={ChevronLeftGlyph} size="xsm" color="inherit" />
      <span>{label}</span>
    </button>
  );
}

export function LoopsHeader({
  eyebrow,
  title,
  badge,
  subtitle,
  actions,
}: {
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  badge?: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
}): React.JSX.Element {
  return (
    <header className="mb-5 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 flex-1">
        {eyebrow && (
          <div className="mb-1.5 flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted-foreground">
            {eyebrow}
          </div>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h1 className="truncate text-[22px] font-semibold leading-tight tracking-[-0.02em] text-foreground">
            {title}
          </h1>
          {badge}
        </div>
        {subtitle && <p className="mt-1 text-[13px] text-muted-foreground">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Toolbar({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">{children}</div>;
}
