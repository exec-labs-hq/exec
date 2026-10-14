/** A compact upward affordance for a worker tab that belongs to a parent. */
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { RunGlyph } from '../../../components/icons/index.js';

export function WorkerTabParentLink({
  parentTitle,
  active = false,
  onOpenParent,
}: {
  parentTitle: string;
  active?: boolean;
  onOpenParent: () => void;
}): React.JSX.Element {
  return (
    <Tooltip content="Open parent" hasHoverIndication={false}>
      <button
        type="button"
        aria-label={`Open parent ${parentTitle}`}
        onClick={(event) => {
          event.stopPropagation();
          onOpenParent();
        }}
        className={
          'flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground outline-none ' +
          'transition-[opacity,color,background] duration-(--duration-fast) ' +
          'group-hover/tab:opacity-100 group-focus-within/tab:opacity-100 group-data-[active=true]/tab:opacity-100 interactive-surface ' +
          'hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none ' +
          (active ? 'opacity-100' : 'opacity-0')
        }
      >
        <Icon icon={RunGlyph} size="xsm" color="inherit" />
      </button>
    </Tooltip>
  );
}
