import { Icon } from '@astryxdesign/core/Icon';

import type { LoopDraft } from '../model/loop-configuration.js';
import { TRIGGERS, type TriggerMeta } from '../model/loop-presentation.js';
import { Panel } from './LoopSurfaceCards.js';
import { LoopSchedulePicker } from './LoopSchedulePicker.js';

export function LoopConfigurationTrigger({
  draft,
  editing,
  onUpdate,
}: {
  draft: LoopDraft;
  editing: boolean;
  onUpdate: (patch: Partial<LoopDraft>) => void;
}): React.JSX.Element {
  return (
    <Panel
      title="Trigger"
      hint={editing ? "A Loop keeps the trigger it was created with." : "What starts a Run of this Loop."}
    >
      <div
        className={`grid gap-2 p-2.5 ${editing ? '' : 'sm:grid-cols-3'}`}
        role={editing ? undefined : 'radiogroup'}
        aria-label={editing ? undefined : 'Trigger'}
      >
        {TRIGGERS.filter((trigger) => !editing || draft.type === trigger.id).map((trigger) => (
          <TriggerChoiceCard
            key={trigger.id}
            trigger={trigger}
            selected={draft.type === trigger.id}
            fixed={editing}
            onSelect={
              trigger.unavailable || editing
                ? undefined
                : () => onUpdate({ type: trigger.id as LoopDraft['type'] })
            }
          />
        ))}
      </div>
      {draft.type === 'scheduled' && (
        <div className="border-t border-border">
          <LoopSchedulePicker
            schedule={draft.schedule}
            onChange={(schedule) => onUpdate({ schedule })}
          />
        </div>
      )}
    </Panel>
  );
}

function TriggerChoiceCard({
  trigger,
  selected,
  fixed = false,
  onSelect,
}: {
  trigger: TriggerMeta;
  selected: boolean;
  fixed?: boolean;
  onSelect?: () => void;
}): React.JSX.Element {
  const unavailable = trigger.unavailable === true;
  if (fixed) {
    return (
      <div className="flex flex-col rounded-sm border border-border bg-muted/40 p-2.5 text-left">
        <span className="flex items-center gap-2">
          <span className="text-muted-foreground"><Icon icon={trigger.glyph} size="xsm" color="inherit" /></span>
          <span className="text-[12px] font-medium text-foreground">{trigger.label}</span>
        </span>
        <span className="mt-1 text-[11px] leading-5 text-muted-foreground">{trigger.description}</span>
      </div>
    );
  }
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-disabled={unavailable}
      className={`flex flex-col rounded-sm border p-2.5 text-left outline-none transition-colors duration-(--duration-fast) ${
        selected ? 'border-primary bg-primary/10' : 'border-border bg-background hover:border-border-strong focus-visible:border-border-strong'
      } ${unavailable ? 'cursor-not-allowed opacity-55' : ''}`}
      onClick={() => { if (!unavailable) onSelect?.(); }}
    >
      <span className="flex items-center gap-2">
        <span className={selected ? 'text-primary' : 'text-muted-foreground'}><Icon icon={trigger.glyph} size="xsm" color="inherit" /></span>
        <span className="text-[12px] font-medium text-foreground">{trigger.label}</span>
        {unavailable && <span className="ml-auto rounded-sm bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">Coming soon</span>}
      </span>
      <span className="mt-1 text-[11px] leading-5 text-muted-foreground">{trigger.description}</span>
    </button>
  );
}
