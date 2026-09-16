import { Selector } from '@astryxdesign/core/Selector';

import { TIME_LIMITS, type LoopDraft } from '../model/loop-configuration.js';
import { formatDuration } from '../model/loop-time-formatters.js';
import { Panel, PanelRow } from './LoopSurfaceCards.js';

export function LoopConfigurationPolicy({
  draft,
  onUpdate,
}: {
  draft: LoopDraft;
  onUpdate: (patch: Partial<LoopDraft>) => void;
}): React.JSX.Element {
  return (
    <Panel title="Run policy" hint="A Run holds this Loop's place until it finishes or reaches its limit.">
      <PanelRow
        label="Runs on"
        hint="This computer must be awake and Exec must be running for a Run to start."
        control={<span className="text-[12px] text-foreground">This computer</span>}
      />
      <PanelRow
        label="Time limit"
        hint="Reaching the limit ends the Run and keeps its workspace and report."
        control={
          <div className="quiet-selector w-[160px]">
            <Selector
              label="Time limit per Run"
              isLabelHidden
              size="sm"
              value={String(draft.maxRunSeconds)}
              onChange={(value) => onUpdate({ maxRunSeconds: Number(value) })}
              options={TIME_LIMITS.map((seconds) => ({ value: String(seconds), label: formatDuration(seconds) }))}
            />
          </div>
        }
      />
    </Panel>
  );
}
