import { LoopConfigurationAgent } from './LoopConfigurationAgent.js';
import { LoopConfigurationPlan } from './LoopConfigurationPlan.js';
import { useLoopConfigurationOptions } from '../runtime/useLoopConfigurationOptions.js';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { budgetMaximum, draftProblem, type LoopConfigurationProps, type LoopDraft } from '../model/loop-configuration.js';
import { LoopBackButton, LoopsHeader, NARROW_COLUMN } from './LoopSurfaceLayout.js';
import { LoopConfigurationDefinition } from './LoopConfigurationDefinition.js';
import { LoopConfigurationPolicy } from './LoopConfigurationPolicy.js';
import { LoopSchedulePicker } from './LoopSchedulePicker.js';
import { Panel } from './LoopSurfaceCards.js';

export function LoopConfigurationForm({
  heading,
  submitLabel,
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
  const problem = draftProblem(draft);
  const [showProblem, setShowProblem] = useState(false);
  useEffect(() => { if (!problem) setShowProblem(false); }, [problem]);
  const projectOptions = useMemo(() => projects.map((project) => ({ value: project.id, label: project.name })), [projects]);
  const update = (patch: Partial<LoopDraft>): void => {
    const next = {...draft, ...patch};
    if (patch.projectId && patch.projectId !== draft.projectId) next.planRef = null;
    const maximum = budgetMaximum(next);
    if (maximum >= 60 && next.timeLimitSeconds > maximum) next.timeLimitSeconds = maximum;
    onChange(next);
  };
  const options = useLoopConfigurationOptions(draft, editing, update);

  return (
    <div className={`${NARROW_COLUMN} flex flex-col gap-2 ${presentation === 'drawer' ? 'py-6' : ''}`}>
      <LoopBackButton label="Loops" onClick={onCancel} />
      <LoopsHeader
        title={heading}
        subtitle="Choose the goal, agent, plan, and limits."
      />
      <div className="space-y-3">
        <LoopConfigurationDefinition draft={draft} editing={editing} projectOptions={projectOptions} onUpdate={update} />
        <LoopConfigurationAgent draft={draft} options={options} onUpdate={update} />
        <Panel title="Schedule" hint="Off means this Loop ends the first time its goal is achieved.">
          <label className="flex items-center justify-between px-3.5 py-3 text-[12px] text-foreground">Run on a schedule<input type="checkbox" role="switch" checked={draft.scheduled !== false} onChange={(event) => update({scheduled: event.target.checked})} className="accent-primary" /></label>
          {draft.scheduled !== false &&
          <LoopSchedulePicker
            schedule={draft.schedule}
            onChange={(schedule) => update({ schedule })}
          />}
        </Panel>
        <LoopConfigurationPolicy section="budget" draft={draft} onUpdate={update} />
        <LoopConfigurationPlan draft={draft} options={options} onUpdate={update} />
        <LoopConfigurationPolicy section="worktree" draft={draft} onUpdate={update} />
        {(error ?? (showProblem ? problem : null)) ? (
          <ErrorNotice
            title={(error ?? problem)!}
            onDismiss={showProblem && !error ? () => setShowProblem(false) : undefined}
          />
        ) : null}
        <div className="flex items-center justify-end gap-2 pt-1">
          <Button label="Cancel" variant="secondary" size="sm" onClick={onCancel} />
          <Button label={submitLabel} variant="primary" size="sm" isDisabled={busy} onClick={() => { if (problem) { setShowProblem(true); return; } onSubmit(); }} />
        </div>
      </div>
    </div>
  );
}
