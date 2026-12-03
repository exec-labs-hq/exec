import { Icon } from '@astryxdesign/core/Icon';

import { ChevronLeftGlyph } from '../../../components/icons/index.js';

export { PageHeader as LoopsHeader, PageScreen as LoopsScreen } from '../../../components/layout/PageSurface.js';

export const COLUMN = 'mx-auto w-full max-w-[920px] px-8';
export const NARROW_COLUMN = 'mx-auto w-full max-w-[880px] px-8';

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

export function Toolbar({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">{children}</div>;
}
