import { Selector } from '@astryxdesign/core/Selector';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';

import type { LoopDraft } from '../model/loop-configuration.js';
import { Panel, PanelRow } from './LoopSurfaceCards.js';

export function LoopConfigurationDefinition({
  draft,
  editing,
  projectOptions,
  onUpdate,
}: {
  draft: LoopDraft;
  editing: boolean;
  projectOptions: Array<{ value: string; label: string }>;
  onUpdate: (patch: Partial<LoopDraft>) => void;
}): React.JSX.Element {
  return (
    <Panel title="Definition" hint="What this recurring Goal is for, and where it belongs.">
      <PanelRow label="Name" htmlFor="loop-name" stacked>
        <TextInput
          id="loop-name"
          label="Name"
          isLabelHidden
          size="sm"
          placeholder="Dependency drift"
          value={draft.name}
          onChange={(name) => onUpdate({ name })}
        />
      </PanelRow>
      <PanelRow
        label="Project"
        hint={editing ? "A Loop stays with the Project it was created for." : undefined}
        control={
          editing ? (
            <span className="text-[12.5px] text-muted-foreground">
              {projectOptions.find((option) => option.value === draft.projectId)?.label ??
                "This Project is not on this computer"}
            </span>
          ) : (
            <div className="quiet-selector w-[240px]">
              <Selector
                label="Project"
                isLabelHidden
                size="sm"
                value={draft.projectId}
                onChange={(projectId) => onUpdate({ projectId })}
                options={projectOptions}
              />
            </div>
          )
        }
      />
      <PanelRow
        label="Objective"
        hint="Describe the outcome, not the steps. Each scheduled Goal starts from this."
        htmlFor="loop-objective"
        stacked
      >
        <TextArea
          id="loop-objective"
          label="Objective"
          isLabelHidden
          placeholder="Compare every direct dependency against its latest release and flag anything with a breaking change."
          rows={4}
          value={draft.objective}
          onChange={(objective) => onUpdate({ objective })}
        />
      </PanelRow>
    </Panel>
  );
}
