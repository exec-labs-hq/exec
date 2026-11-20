import { Tooltip } from '@astryxdesign/core/Tooltip';

import type { HarnessModelEffort } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { EffortGlyph } from '../../conversations/model-picker-public.js';

export interface VoiceModelTriggerProps {
  /** The floating window has no room for an overlapping hover hint. */
  movesWindow?: boolean;
  readOnly?: boolean;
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

/** Keep the model identifiable when no selection is available. */
export function VoiceModelLabel({ modelName, movesWindow = false }: { modelName: string; movesWindow?: boolean }): React.JSX.Element {
  return <span aria-label={`Model: ${modelName}`} title={modelName} data-testid="model-label"
    className={`flex h-6 min-w-0 items-center rounded-sm px-1.5 type-caption text-muted-foreground ${movesWindow ? 'max-w-32' : 'max-w-36'}`}>
    <span className="truncate">{modelName}</span>
  </span>;
}

/** Signal bars show the chosen effort and open the shared effort and model picker. */
export function VoiceModelTrigger({ open, onToggle, modelName, efforts, effort, effortLabel, movesWindow = false, readOnly = false }: VoiceModelTriggerProps): React.JSX.Element {
  const title = `${modelName}${effortLabel ? `, ${effortLabel} effort` : ''}`;
  if (readOnly) return <VoiceModelLabel modelName={modelName} movesWindow={movesWindow} />;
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
