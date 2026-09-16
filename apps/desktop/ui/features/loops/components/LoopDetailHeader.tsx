import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import type { LoopDetailTab } from '../model/loop-detail.js';
import type { LoopView } from '../model/contracts.js';
import { loopStateMeta, triggerMeta, triggerSummary } from '../model/loop-presentation.js';
import { formatDuration } from '../model/loop-time-formatters.js';
import { loopDisplayState } from '../model/loop-activity.js';
import { Dot, StatePill } from './LoopSurfaceState.js';
import { LoopDetailOverflowMenu } from './LoopDetailOverflowMenu.js';

export function LoopDetailHeader({
  loop,
  tab,
  busy,
  onBack,
  onSelectTab,
  onRunNow,
  onEdit,
  onTogglePause,
  onDelete,
  runCount,
}: {
  loop: LoopView;
  tab: LoopDetailTab;
  busy: boolean;
  runCount: number;
  onBack: () => void;
  onSelectTab: (tab: LoopDetailTab) => void;
  onRunNow: () => void;
  onEdit: () => void;
  onTogglePause: () => void;
  onDelete: () => void;
}): React.JSX.Element {
  const state = loopStateMeta(loopDisplayState(loop));
  const trigger = triggerMeta(loop.type);
  return (
    <>
    <header className="mb-4">
      <div className="mb-1 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
        <button type="button" className="rounded-sm outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground" onClick={onBack}>
          Loops
        </button>
        <span aria-hidden="true" className="text-muted-foreground/50">/</span>
        <span className="truncate">{loop.projectName}</span>
      </div>
      <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.02em] text-foreground">
        <span className="flex min-w-0 items-center gap-2.5">
          <span className="truncate">{loop.name}</span>
          <StatePill variant={state.variant} label={state.label} />
        </span>
      </h1>
      <p className="mt-1 text-[12.5px] text-muted-foreground">
        <span className="flex min-w-0 items-center">
          <span className="flex shrink-0 items-center gap-1.5 text-foreground">
            <Icon icon={trigger.glyph} size="xsm" color="inherit" />
            {trigger.label}
          </span>
          <Dot />
          <span className="truncate">{triggerSummary(loop)}</span>
          <Dot />
          <span className="shrink-0">Up to {formatDuration(loop.maxRunSeconds)} per Run</span>
        </span>
      </p>
    </header>
    <div className="mb-4 flex items-center gap-2">
      <Button label="Run now" variant="primary" size="sm" isDisabled={busy || loop.state === 'paused'} onClick={onRunNow} />
      <Button label="Edit" variant="secondary" size="sm" onClick={onEdit} />
      <LoopDetailOverflowMenu loop={loop} onTogglePause={onTogglePause} onDelete={onDelete} />
    </div>
    <nav className="mb-3 flex items-center gap-4 border-b border-border" role="tablist" aria-label="Loop views">
      <DetailTabButton label="Overview" selected={tab === 'overview'} onSelect={() => onSelectTab('overview')} />
      <DetailTabButton label="Runs" count={runCount} selected={tab === 'runs'} onSelect={() => onSelectTab('runs')} />
    </nav>
    </>
  );
}

function DetailTabButton({ label, count, selected, onSelect }: {
  label: string;
  count?: number;
  selected: boolean;
  onSelect: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      className={`-mb-px flex items-center gap-1.5 border-b py-1.5 text-[12px] outline-none transition-colors duration-(--duration-fast) ${selected ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground focus-visible:text-foreground'}`}
      onClick={onSelect}
    >
      {label}
      {count !== undefined && <span className="text-muted-foreground/70">{count}</span>}
    </button>
  );
}
