import { Icon } from '@astryxdesign/core/Icon';

import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import type { HarnessModelEffort } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { EffortGlyph } from './EffortGlyph.js';

/** The model picker's trigger: the model and effort as text, or in a compact row one glyph that conveys the effort. */
export function ModelTriggerContent({ compact, label, effortLabel, efforts, effort }: {
  compact: boolean;
  label: string;
  effortLabel: string | null;
  efforts: readonly HarnessModelEffort[];
  effort: string | null;
}): React.JSX.Element {
  return (
    <>
      {compact ? (
        <EffortGlyph count={efforts.length} index={Math.max(0, efforts.findIndex((rung) => rung.id === effort))} />
      ) : (
        <>
          <span className="truncate font-medium text-foreground">{label}</span>
          {effortLabel && <span className="hidden sm:inline truncate text-muted-foreground">{effortLabel}</span>}
        </>
      )}
      <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
    </>
  );
}
