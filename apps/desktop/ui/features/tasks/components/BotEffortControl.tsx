import { Icon } from '@astryxdesign/core/Icon';
import type { HarnessModelEffort } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { ChevronDownGlyph } from '../../../components/icons/index.js';
import { modelEffortLabel } from '../../conversations/model-effort-public.js';
import { EffortGlyph, EffortPanel } from '../../conversations/model-picker-public.js';
import { BotEnginePopover } from './BotEnginePopover.js';

export function BotEffortControl({ modelName, efforts, effort, onEffortChange, open, onOpenChange, disabled }: {
  modelName: string;
  efforts: readonly HarnessModelEffort[];
  effort: string | null;
  onEffortChange: (effort: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled: boolean;
}): React.JSX.Element | null {
  const index = Math.max(0, efforts.findIndex(item => item.id === effort));
  const rung = efforts[index];
  if (!rung) return null;
  const label = modelEffortLabel(rung.id);
  return (
    <BotEnginePopover label={`Reasoning effort: ${label}`} popup="dialog" open={open} onOpenChange={onOpenChange}
      disabled={disabled || efforts.length === 1}
      content={<EffortPanel modelName={modelName} efforts={efforts} effort={effort} onEffortChange={onEffortChange} />}>
      <EffortGlyph count={efforts.length} index={index} />
      <span className="min-w-0 max-w-20 truncate">{label}</span>
      <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
    </BotEnginePopover>
  );
}
