import { Selector } from '@astryxdesign/core/Selector';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';

import {
  LOCAL_HOST_ID,
  extractHostIdFromId,
  isRemoteHostId,
} from '../../../entities/ssh-host/public.js';
import { HostStatusBadge, RunOnSelector } from '../../hosts/public.js';
import type { LoopDraft } from '../model/loop-configuration.js';
import { Panel, PanelRow } from './LoopSurfaceCards.js';

export function LoopConfigurationDefinition({
  draft,
  editing,
  hostId,
  hostLabel,
  disabled = false,
  projectOptions,
  onHostChange,
  onUpdate,
}: {
  draft: LoopDraft;
  editing: boolean;
  hostId?: string;
  hostLabel?: string;
  disabled?: boolean;
  projectOptions: Array<{ value: string; label: string }>;
  onHostChange?: (hostId: string) => void;
  onUpdate: (patch: Partial<LoopDraft>) => void;
}): React.JSX.Element {
  const resolvedHostId = hostId ?? draft.hostId ?? extractHostIdFromId(draft.projectId);
  const displayHostLabel = hostLabel ?? (resolvedHostId === LOCAL_HOST_ID ? 'This Mac' : 'SSH host');
  const noHostProjects = !editing && projectOptions.length === 0;

  return (
    <Panel title="Definition" hint="What this Loop is for, and where it belongs.">
      <PanelRow
        label="Run on"
        hint={editing ? 'A Loop stays on the host where it was created.' : 'Choose This Mac or a connected SSH host.'}
        control={
          editing ? (
            <span className="inline-flex items-center gap-2 type-caption text-muted-foreground">
              <span className="font-medium text-foreground">{displayHostLabel}</span>
              <HostStatusBadge hostId={resolvedHostId} showLocal={!isRemoteHostId(resolvedHostId)} />
            </span>
          ) : (
            <div className="w-60">
              <RunOnSelector
                value={resolvedHostId}
                onChange={(nextHostId) => onHostChange?.(nextHostId)}
                disabled={disabled}
                allowConnectNew
                label="Run on"
              />
            </div>
          )
        }
      />
      <PanelRow
        label="Project"
        hint={
          editing
            ? 'A Loop stays with the Project it was created for.'
            : noHostProjects
              ? 'No projects are registered on this host yet.'
              : undefined
        }
        control={
          editing ? (
            <span className="type-caption text-muted-foreground">
              {projectOptions.find((option) => option.value === draft.projectId)?.label ??
                'This Project is not on this host'}
            </span>
          ) : (
            <div className="quiet-selector w-60">
              <Selector
                label="Project"
                isLabelHidden
                size="sm"
                isDisabled={disabled || noHostProjects}
                value={draft.projectId}
                onChange={(projectId) => onUpdate({ projectId })}
                options={noHostProjects ? [{ value: '', label: 'No projects on this host' }] : projectOptions}
              />
            </div>
          )
        }
      />
      <PanelRow label="Name" htmlFor="loop-name" stacked>
        <TextInput
          id="loop-name"
          label="Name"
          isLabelHidden
          size="sm"
          isDisabled={disabled}
          placeholder="Dependency drift"
          value={draft.name}
          onChange={(name) => onUpdate({ name })}
        />
      </PanelRow>
      <PanelRow
        label="Goal"
        hint="Describe the outcome, not the steps. This Loop runs until it is true."
        htmlFor="loop-goal"
        stacked
      >
        <TextArea
          id="loop-goal"
          label="Goal"
          isLabelHidden
          isDisabled={disabled}
          placeholder="Every direct dependency is on its latest release, or has a recorded reason it is not."
          rows={4}
          value={draft.goal}
          onChange={(goal) => onUpdate({ goal })}
        />
      </PanelRow>
    </Panel>
  );
}
