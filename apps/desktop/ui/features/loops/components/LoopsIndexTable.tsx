import { Icon } from '@astryxdesign/core/Icon';

import { ChevronRightGlyph } from '../../../components/icons/index.js';
import type { LoopView } from '../model/contracts.js';
import { scheduleSummary } from '../model/loop-presentation.js';
import { formatMoment } from '../model/loop-time-formatters.js';
import { StatePill } from './LoopSurfaceState.js';

/** Definition rows stay edge-to-edge with Settings-grade precision. */
export function LoopsIndexTable({
  loops,
  onOpenLoop,
}: {
  loops: LoopView[];
  onOpenLoop: (loopId: string) => void;
}): React.JSX.Element {
  return (
    <div className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border">
      <div className="flex items-center gap-3 bg-muted/20 px-4 py-2.5 text-[11.5px] font-medium text-muted-foreground">
        <span className="min-w-0 flex-1">Schedule</span>
        <span className="hidden w-[180px] shrink-0 md:block">Repeats</span>
        <span className="w-[180px] shrink-0 text-right">Next due</span>
        <span className="w-4 shrink-0" aria-hidden="true" />
      </div>
      <ul className="divide-y divide-border">
        {loops.map((loop) => (
          <LoopRow key={loop.id} loop={loop} onOpen={onOpenLoop} />
        ))}
      </ul>
      {loops.length === 0 && (
        <p className="px-4 py-10 text-center text-[12.5px] text-muted-foreground">
          No schedule matches these filters.
        </p>
      )}
    </div>
  );
}

function LoopRow({
  loop,
  onOpen,
}: {
  loop: LoopView;
  onOpen: (loopId: string) => void;
}): React.JSX.Element | null {
  const schedule = loop.schedule;
  if (!schedule) return null;
  const state =
    loop.state === 'paused'
      ? { variant: 'neutral' as const, label: 'Paused' }
      : { variant: 'success' as const, label: 'Active' };

  return (
    <li>
      <button
        type="button"
        aria-label={`${loop.name}, ${state.label}`}
        onClick={() => onOpen(loop.id)}
        className="group flex w-full items-center gap-3 px-4 py-3 text-left outline-none transition-colors duration-(--duration-fast) hover:bg-muted/60 focus-visible:bg-muted/60"
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-sm bg-muted/60 text-muted-foreground transition-colors group-hover:text-foreground">
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[13px] font-medium text-foreground">
              {loop.name}
            </span>
            <StatePill variant={state.variant} label={state.label} quiet />
          </span>
          <span className="mt-0.5 flex min-w-0 items-center text-[11.5px] text-muted-foreground">
            <span className="truncate">{loop.projectName}</span>
            <span className="mx-1.5 opacity-40 md:hidden">/</span>
            <span className="truncate md:hidden">{scheduleSummary(schedule)}</span>
          </span>
        </span>
        <span className="hidden w-[180px] shrink-0 truncate text-[12.5px] text-muted-foreground md:block">
          {scheduleSummary(schedule)}
        </span>
        <span className="w-[180px] shrink-0 truncate text-right font-mono text-[12px] text-muted-foreground">
          {loop.state === 'paused' ? 'Paused' : formatMoment(loop.nextDueAtMs)}
        </span>
        <span className="flex w-4 shrink-0 justify-end text-muted-foreground opacity-0 transition-all duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:opacity-100 group-focus-visible:opacity-100">
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      </button>
    </li>
  );
}
