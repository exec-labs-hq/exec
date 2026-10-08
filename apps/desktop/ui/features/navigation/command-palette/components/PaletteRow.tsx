import { Icon } from '@astryxdesign/core/Icon';
import { useCommandPaletteContext } from '@astryxdesign/core/CommandPalette';
import { formatAge } from '../model/format.js';
import { splitByMatches } from '../model/highlight.js';
import { tokenize } from '../model/rank.js';
import type { PaletteItem } from '../model/types.js';

/** One result: icon tile, query-highlighted title, quiet detail line, and age for recent work. */
export function PaletteRow({ item }: { item: PaletteItem }): React.JSX.Element {
  const tokens = tokenize(useCommandPaletteContext()?.search ?? '');
  const { detail, icon, updatedAt } = item.auxiliaryData;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground">
        <Icon icon={icon} size="xsm" color="inherit" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] leading-4 text-foreground/80">
          {splitByMatches(item.label, tokens).map((segment, index) => (
            segment.isMatch
              ? <span key={index} className="font-semibold text-foreground">{segment.text}</span>
              : <span key={index}>{segment.text}</span>
          ))}
        </span>
        {detail && <span className="block truncate text-[11.5px] leading-4 text-muted-foreground">{detail}</span>}
      </span>
      {updatedAt !== undefined && (
        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{formatAge(updatedAt)}</span>
      )}
    </div>
  );
}
