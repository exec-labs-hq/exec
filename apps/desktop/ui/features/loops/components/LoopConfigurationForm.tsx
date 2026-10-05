import { useEffect, useMemo, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';

import { draftProblem, type LoopConfigurationProps, type LoopDraft } from '../model/loop-configuration.js';
import { NARROW_COLUMN, LoopsHeader } from './LoopSurfaceLayout.js';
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
  const update = (patch: Partial<LoopDraft>): void => onChange({ ...draft, ...patch });

  return (
    <div className={`${NARROW_COLUMN} ${presentation === 'drawer' ? 'py-6' : ''}`}>
      <LoopsHeader
        eyebrow={<><button type="button" className="rounded-sm outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground" onClick={onCancel}>Loops</button><span aria-hidden="true" className="text-muted-foreground/50">/</span><span>{heading}</span></>}
        title={heading}
        subtitle="Define what repeats, when it repeats, and where it belongs."
      />
      <div className="space-y-3">
        <LoopConfigurationDefinition draft={draft} editing={editing} projectOptions={projectOptions} onUpdate={update} />
        <Panel title="Schedule" hint="When Exec should start this Loop.">
          <LoopSchedulePicker
            schedule={draft.schedule}
            onChange={(schedule) => update({ schedule })}
          />
        </Panel>
        <LoopConfigurationPolicy draft={draft} onUpdate={update} />
        {(showProblem && problem) || error ? <p className="text-[11.5px] text-destructive" role="alert">{error ?? problem}</p> : null}
        <div className="flex items-center justify-end gap-2 pt-1">
          <Button label="Cancel" variant="secondary" size="sm" onClick={onCancel} />
          <Button label={submitLabel} variant="primary" size="sm" isDisabled={busy} onClick={() => { if (problem) { setShowProblem(true); return; } onSubmit(); }} />
        </div>
      </div>
    </div>
  );
}
