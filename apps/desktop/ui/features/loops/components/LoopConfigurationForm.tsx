import { useEffect, useMemo, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import {
  LOCAL_HOST_ID,
  extractHostIdFromId,
  useSshHosts,
} from '../../../entities/ssh-host/public.js';
import {
  applyHostChangeToDraft,
  budgetMaximum,
  draftProblem,
  loopHostStatus,
  type LoopConfigurationProps,
  type LoopDraft,
} from '../model/loop-configuration.js';
import { useLoopConfigurationOptions } from '../runtime/useLoopConfigurationOptions.js';
import { LoopConfigurationAgent } from './LoopConfigurationAgent.js';
import { LoopConfigurationDefinition } from './LoopConfigurationDefinition.js';
import { LoopConfigurationPlan } from './LoopConfigurationPlan.js';
import { LoopConfigurationPolicy } from './LoopConfigurationPolicy.js';
import { LoopMcpGrantsSection } from './LoopMcpGrantsSection.js';
import { LoopSchedulePicker } from './LoopSchedulePicker.js';
import { Panel } from './LoopSurfaceCards.js';
import { LoopBackButton, LoopsHeader, NARROW_COLUMN } from './LoopSurfaceLayout.js';

export function LoopConfigurationForm({
  heading,
  submitLabel,
  loopId,
  draft,
  projects,
  busy,
  error,
  editing = false,
  onChange,
  onSubmit,
  onCancel,
  presentation,
}: LoopConfigurationProps & { presentation: 'page' | 'drawer' }): React.JSX.Element {
  const { hostById, loading: hostsLoading } = useSshHosts();
  const selectedHostId = editing
    ? (extractHostIdFromId(loopId) !== LOCAL_HOST_ID
      ? extractHostIdFromId(loopId)
      : (draft.hostId ?? extractHostIdFromId(draft.projectId)))
    : (draft.hostId ?? extractHostIdFromId(draft.projectId));
  const selectedHost = hostById(selectedHostId);
  const hostStatus = loopHostStatus(selectedHostId, selectedHost, hostsLoading);
  const mutationsDisabled = busy || (editing && hostStatus.offline);
  const problem = draftProblem(draft);
  const [showProblem, setShowProblem] = useState(false);
  useEffect(() => { if (!problem) setShowProblem(false); }, [problem]);

  const projectOptions = useMemo(() => {
    const scoped = editing
      ? projects
      : projects.filter((project) => extractHostIdFromId(project.id) === selectedHostId);
    return scoped.map((project) => ({ value: project.id, label: project.name }));
  }, [editing, projects, selectedHostId]);

  const update = (patch: Partial<LoopDraft>): void => {
    const next = { ...draft, ...patch };
    if (patch.projectId && patch.projectId !== draft.projectId) next.planRef = null;
    const maximum = budgetMaximum(next);
    if (maximum >= 60 && next.timeLimitSeconds > maximum) next.timeLimitSeconds = maximum;
    onChange(next);
  };

  const handleHostChange = (nextHostId: string): void => {
    onChange(applyHostChangeToDraft(draft, nextHostId, projects, hostById(nextHostId)));
  };

  const options = useLoopConfigurationOptions(draft, editing, update, hostStatus.offline, selectedHostId);

  return (
    <div className={`${NARROW_COLUMN} flex flex-col gap-2 ${presentation === 'drawer' ? 'py-6' : ''}`}>
      <LoopBackButton label="Loops" onClick={onCancel} />
      <LoopsHeader
        title={heading}
        subtitle="Choose the host, goal, agent, plan, and limits."
      />
      {editing && hostStatus.offlineNotice && (
        <Banner
          status="warning"
          title={hostStatus.offlineNotice}
          description="Saved settings remain visible. Reconnect the host to save changes."
        />
      )}
      <div className="space-y-3">
        <LoopConfigurationDefinition
          draft={draft}
          editing={editing}
          hostId={selectedHostId}
          hostLabel={hostStatus.hostLabel}
          disabled={mutationsDisabled}
          projectOptions={projectOptions}
          onHostChange={handleHostChange}
          onUpdate={update}
        />
        <LoopConfigurationAgent draft={draft} options={options} onUpdate={update} />
        <Panel title="Schedule" hint="Off means this Loop ends the first time its goal is achieved.">
          <label className="flex items-center justify-between px-3.5 py-3 type-caption text-foreground">
            Run on a schedule
            <input
              type="checkbox"
              role="switch"
              disabled={mutationsDisabled}
              checked={draft.scheduled !== false}
              onChange={(event) => update({ scheduled: event.target.checked })}
              className="accent-primary"
            />
          </label>
          {draft.scheduled !== false && (
            <LoopSchedulePicker
              schedule={draft.schedule}
              onChange={(schedule) => {
                if (!mutationsDisabled) update({ schedule });
              }}
            />
          )}
        </Panel>
        <LoopConfigurationPolicy
          section="budget"
          draft={draft}
          hostId={selectedHostId}
          host={selectedHost}
          disabled={mutationsDisabled}
          onUpdate={update}
        />
        <LoopConfigurationPlan draft={draft} options={options} onUpdate={update} />
        <LoopConfigurationPolicy
          section="worktree"
          draft={draft}
          hostId={selectedHostId}
          host={selectedHost}
          disabled={mutationsDisabled}
          onUpdate={update}
        />
        <LoopMcpGrantsSection
          key={selectedHostId}
          hostId={selectedHostId}
          loopId={loopId}
          draft={draft}
          disabled={mutationsDisabled}
          onUpdate={update}
        />
        {(error ?? (showProblem ? problem : null)) ? (
          <ErrorNotice
            title={(error ?? problem)!}
            onDismiss={showProblem && !error ? () => setShowProblem(false) : undefined}
          />
        ) : null}
        <div className="flex items-center justify-end gap-2 pt-1">
          <Button label="Cancel" variant="secondary" size="sm" onClick={onCancel} />
          <Button
            label={submitLabel}
            variant="primary"
            size="sm"
            isDisabled={mutationsDisabled}
            onClick={() => {
              if (problem) {
                setShowProblem(true);
                return;
              }
              onSubmit();
            }}
          />
        </div>
      </div>
    </div>
  );
}
