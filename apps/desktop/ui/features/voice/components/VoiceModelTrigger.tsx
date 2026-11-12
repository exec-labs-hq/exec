import { Tooltip } from '@astryxdesign/core/Tooltip';

import type { HarnessModelEffort } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { EffortGlyph } from '../../conversations/model-picker-public.js';

export interface VoiceModelTriggerProps {
  /** The floating window has no room for an overlapping hover hint. */
  movesWindow?: boolean;
  open: boolean;
  onToggle: () => void;
  /** The model doing the work, and the effort in use, for the tooltip and the accessible name. */
  modelName: string;
  efforts: readonly HarnessModelEffort[];
  effort: string | null;
  effortLabel: string | null;
}

const focusRing =
  'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-agent';

/**
 * The model and effort button inside a circular pill control matching Mute and End: the effort as
 * signal bars with no chevron. It opens the effort popover, which leads on to the list of models.
 */
export function VoiceModelTrigger({ open, onToggle, modelName, efforts, effort, effortLabel, movesWindow = false }: VoiceModelTriggerProps): React.JSX.Element {
  const title = `${modelName}${effortLabel ? `, ${effortLabel} effort` : ''}`;
  return (
    <Tooltip content={`${title}. Change model and effort.`} hasHoverIndication={false} isEnabled={!movesWindow}>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Change model and effort. Now ${title}.`}
        data-testid="model-picker"
        onClick={onToggle}
        className={`flex size-8 shrink-0 items-center justify-center rounded-pill transition-colors duration-(--duration-fast) hover:bg-border-strong motion-reduce:transition-none ${open ? 'bg-border-strong text-foreground' : 'bg-muted text-foreground'} ${focusRing}`}
      >
        <EffortGlyph count={efforts.length} index={Math.max(0, efforts.findIndex((rung) => rung.id === effort))} />
      </button>
    </Tooltip>
  );
}
