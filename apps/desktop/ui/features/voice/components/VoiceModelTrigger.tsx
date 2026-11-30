import { Tooltip } from '@astryxdesign/core/Tooltip';

import type { HarnessModelEffort } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { EffortGlyph } from '../../conversations/model-picker-public.js';

export interface VoiceModelEffort {
  modelName: string | null;
  efforts: readonly HarnessModelEffort[];
  effort: string | null;
  effortLabel: string | null;
}

export interface VoiceModelTriggerProps extends VoiceModelEffort {
  /** The floating window has no room for an overlapping hover hint. */
  movesWindow?: boolean;
  readOnly?: boolean;
  open: boolean;
  onToggle: () => void;
  /** The model doing the work, and the effort in use, for the tooltip and the accessible name. */
  modelName: string;
}

const slot = 'flex size-8 shrink-0 items-center justify-center rounded-pill';
const focusRing =
  'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-agent';

const effortTitle = ({ modelName, effortLabel }: VoiceModelEffort): string =>
  modelName ? `${modelName}${effortLabel ? `, ${effortLabel} effort` : ''}` : 'Model effort unavailable';

function ModelEffortBars({ efforts, effort }: Pick<VoiceModelEffort, 'efforts' | 'effort'>): React.JSX.Element {
  return <EffortGlyph count={efforts.length} index={Math.max(0, efforts.findIndex((rung) => rung.id === effort))} />;
}

/** The same effort slot on a call that cannot change model or effort. */
export function VoiceModelEffortMark({ info }: { info: VoiceModelEffort }): React.JSX.Element {
  const title = effortTitle(info);
  return (
    <span role="img" aria-label={title} title={title} data-testid="model-effort" className={`${slot} bg-muted text-foreground`}>
      <ModelEffortBars efforts={info.efforts} effort={info.effort} />
    </span>
  );
}

/** Keep the model identifiable when no selection is available. */
export function VoiceModelLabel({ modelName, movesWindow = false }: { modelName: string; movesWindow?: boolean }): React.JSX.Element {
  return <span aria-label={`Model: ${modelName}`} title={modelName} data-testid="model-label"
    className={`flex h-6 min-w-0 items-center rounded-sm px-1.5 type-caption text-muted-foreground ${movesWindow ? 'max-w-32' : 'max-w-36'}`}>
    <span className="truncate">{modelName}</span>
  </span>;
}

/** Signal bars show the chosen effort and open the shared effort and model picker. */
export function VoiceModelTrigger({ open, onToggle, modelName, efforts, effort, effortLabel, movesWindow = false, readOnly = false }: VoiceModelTriggerProps): React.JSX.Element {
  const title = effortTitle({ modelName, efforts, effort, effortLabel });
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
        className={`${slot} transition-colors duration-(--duration-fast) hover:bg-border-strong motion-reduce:transition-none ${open ? 'bg-border-strong text-foreground' : 'bg-muted text-foreground'} ${focusRing}`}
      >
        <ModelEffortBars efforts={efforts} effort={effort} />
      </button>
    </Tooltip>
  );
}
