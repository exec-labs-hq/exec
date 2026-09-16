import type { LoopType } from '../model/contracts.js';
import { LOOP_STATE_FILTERS, type LoopStateFilter, type LoopTypeFilter } from '../model/loop-index-filters.js';
import { TRIGGERS } from '../model/loop-presentation.js';
import { Divider, Pill, PillGroup } from './LoopSurfaceControls.js';

export function LoopsIndexFilters({
  loopsCount,
  state,
  stateCounts,
  type,
  typeCounts,
  onStateChange,
  onTypeChange,
}: {
  loopsCount: number;
  state: LoopStateFilter;
  stateCounts: Record<LoopStateFilter, number>;
  type: LoopTypeFilter;
  typeCounts: Record<LoopType, number>;
  onStateChange: (state: LoopStateFilter) => void;
  onTypeChange: (type: LoopTypeFilter) => void;
}): React.JSX.Element {
  return (
    <div className="mb-3 mt-7 flex flex-wrap items-center gap-x-3 gap-y-2">
      <PillGroup label="Filter by trigger">
        <Pill label="All triggers" count={loopsCount} selected={type === 'all'} onSelect={() => onTypeChange('all')} />
        {TRIGGERS.filter((trigger) => !trigger.unavailable).map((trigger) => (
          <Pill
            key={trigger.id}
            glyph={trigger.glyph}
            label={trigger.label}
            count={typeCounts[trigger.id as LoopType]}
            selected={type === trigger.id}
            onSelect={() => onTypeChange(trigger.id as LoopType)}
          />
        ))}
      </PillGroup>
      <Divider />
      <PillGroup label="Filter by state">
        {LOOP_STATE_FILTERS.map((option) => (
          <Pill
            key={option.id}
            label={option.label}
            count={stateCounts[option.id]}
            selected={state === option.id}
            onSelect={() => onStateChange(option.id)}
          />
        ))}
      </PillGroup>
    </div>
  );
}
