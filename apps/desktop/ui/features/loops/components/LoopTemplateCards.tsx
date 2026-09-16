import { Icon } from '@astryxdesign/core/Icon';

import { LOOP_TEMPLATES, TEMPLATE_CATEGORIES, countIn, type LoopTemplate, type TemplateCategory } from '../model/loop-templates.js';
import { formatDuration } from '../model/loop-time-formatters.js';
import { scheduleSummary, triggerMeta } from '../model/loop-presentation.js';
import { Dot } from './LoopSurfaceState.js';
import { Pill, PillGroup } from './LoopSurfaceControls.js';

/** One category vocabulary on both the Loops home and full template shelf. */
export function TemplateCategoryChips({
  category,
  onChange,
}: {
  category: TemplateCategory | 'all';
  onChange: (category: TemplateCategory | 'all') => void;
}): React.JSX.Element {
  return (
    <PillGroup label="Template categories">
      <Pill label="All" count={LOOP_TEMPLATES.length} selected={category === 'all'} onSelect={() => onChange('all')} />
      {TEMPLATE_CATEGORIES.map((entry) => (
        <Pill
          key={entry}
          label={entry}
          count={countIn(entry)}
          selected={category === entry}
          onSelect={() => onChange(entry)}
        />
      ))}
    </PillGroup>
  );
}

/** Template summary before the person chooses a draft to edit. */
export function TemplateCard({
  template,
  onSelect,
}: {
  template: LoopTemplate;
  onSelect: () => void;
}): React.JSX.Element {
  const trigger = triggerMeta(template.type);
  const cadence = template.type === 'scheduled' && template.schedule
    ? scheduleSummary({ ...template.schedule, timezone: '' })
    : 'On request';

  return (
    <button
      type="button"
      className="group flex min-h-[112px] flex-col rounded-card border border-border bg-card/40 p-3 text-left outline-none transition-colors duration-(--duration-fast) hover:bg-card focus-visible:border-border-strong"
      onClick={onSelect}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground">
          <Icon icon={trigger.glyph} size="xsm" color="inherit" />
        </span>
        <span className="truncate text-[12.5px] font-medium text-foreground">{template.name}</span>
      </span>
      <span className="mt-2 text-[11.5px] leading-5 text-muted-foreground">{template.blurb}</span>
      <span className="mt-auto flex min-w-0 items-center pt-2.5 text-[10.5px] text-muted-foreground">
        <span className="truncate">{cadence}</span>
        <Dot />
        <span className="shrink-0">{formatDuration(template.maxRunSeconds)} limit</span>
      </span>
    </button>
  );
}
