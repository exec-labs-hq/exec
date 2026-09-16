import { Icon } from '@astryxdesign/core/Icon';

import { ChevronRightGlyph } from '../../../components/icons/index.js';
import { loopDisplayState } from '../model/loop-activity.js';
import type { LoopView } from '../model/contracts.js';
import { latestRunLine, nextOrLatest } from '../model/loop-index-presentation.js';
import { loopStateMeta, triggerMeta, triggerSummary } from '../model/loop-presentation.js';
import { Dot, StatePill } from './LoopSurfaceState.js';

/** The Loop index is rows rather than cards, so each scan target has one click action. */
export function LoopsIndexTable({
  loops,
  onOpenLoop,
}: {
  loops: LoopView[];
  onOpenLoop: (loopId: string) => void;
}): React.JSX.Element {
  return (
    <div className="overflow-hidden rounded-card border border-border">
      <div className="flex items-center gap-3 border-b border-border bg-card/40 px-3.5 py-1.5 text-[10px] uppercase tracking-[0.05em] text-muted-foreground">
        <span className="min-w-0 flex-1">Loop</span>
        <span className="hidden w-[168px] shrink-0 md:block">Trigger</span>
        <span className="hidden w-[152px] shrink-0 lg:block">Latest Run</span>
        <span className="w-[176px] shrink-0 text-right">Next Run</span>
        <span className="w-4 shrink-0" aria-hidden="true" />
      </div>
      <ul>{loops.map((loop) => <LoopRow key={loop.id} loop={loop} onOpen={onOpenLoop} />)}</ul>
      {loops.length === 0 && <p className="px-4 py-8 text-center text-[12.5px] text-muted-foreground">No Loop matches these filters.</p>}
    </div>
  );
}

function LoopRow({ loop, onOpen }: { loop: LoopView; onOpen: (loopId: string) => void }): React.JSX.Element {
  const state = loopStateMeta(loopDisplayState(loop));
  const trigger = triggerMeta(loop.type);
  return (
    <li>
      <button type="button" aria-label={`${loop.name}, ${trigger.label}, ${state.label}`} className="group flex w-full items-center gap-3 border-b border-border px-3.5 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) last:border-b-0 hover:bg-muted focus-visible:bg-muted" onClick={() => onOpen(loop.id)}>
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground"><Icon icon={trigger.glyph} size="xsm" color="inherit" /></span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2"><span className="truncate text-[13px] text-foreground">{loop.name}</span><StatePill variant={state.variant} label={state.label} quiet /></span>
          <span className="mt-0.5 flex min-w-0 items-center text-[11.5px] text-muted-foreground"><span className="truncate">{loop.projectName}</span><span className="md:hidden"><Dot /></span><span className="truncate md:hidden">{triggerSummary(loop)}</span></span>
        </span>
        <span className="hidden w-[168px] shrink-0 md:block"><span className="block truncate text-[12.5px] text-foreground">{trigger.label}</span><span className="mt-0.5 block truncate text-[11.5px] text-muted-foreground">{triggerSummary(loop)}</span></span>
        <span className="hidden w-[152px] shrink-0 truncate text-[12.5px] text-muted-foreground lg:block">{latestRunLine(loop)}</span>
        <span className="w-[176px] shrink-0 truncate text-right text-[12.5px] text-muted-foreground">{nextOrLatest(loop)}</span>
        <span className="flex w-4 shrink-0 justify-end text-muted-foreground opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 group-focus-visible:opacity-100"><Icon icon={ChevronRightGlyph} size="xsm" color="inherit" /></span>
      </button>
    </li>
  );
}
