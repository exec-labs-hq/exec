import {
  SettingsField,
  SettingsGroup,
  SettingsInput,
  SettingsRow,
  SettingsSegmented,
  SettingsStatus,
} from '../../settings/public.js';
import { assessCandidate } from '../model/candidate-review.js';
import type { MemoryCandidateRecord, MemoryScopeKind, ProjectSummary } from '../model/types.js';
import { ProjectSwitcher } from './ProjectSwitcher.js';

export interface CandidateDraftFormProps {
  candidate: MemoryCandidateRecord;
  title: string;
  body: string;
  scope: MemoryScopeKind;
  onTitleChange: (value: string) => void;
  onBodyChange: (value: string) => void;
  onScopeChange: (value: MemoryScopeKind) => void;
  projectId: string | null;
  projects: readonly ProjectSummary[];
  onProjectChange: (projectId: string | null) => void;
}

export function CandidateDraftForm({
  candidate, title, body, scope, onTitleChange, onBodyChange, onScopeChange,
  projectId, projects, onProjectChange,
}: CandidateDraftFormProps): React.JSX.Element {
  const assessment = assessCandidate(candidate);
  return (
    <>
      <SettingsGroup title="Suggested lesson">
        <div className="flex flex-col gap-3 p-3.5">
          <SettingsField id="candidate-title" label="Title">
            <SettingsInput id="candidate-title" value={title} onChange={onTitleChange} />
          </SettingsField>
          <SettingsField id="candidate-body" label="Lesson">
            <textarea id="candidate-body" value={body} onChange={(event) => onBodyChange(event.target.value)} rows={4} className="w-full rounded-sm border border-border bg-card p-2 type-caption text-foreground outline-none transition-colors duration-(--duration-fast) placeholder:text-muted-foreground focus:border-border-strong" />
          </SettingsField>
          <SettingsRow title="Scope" control={<SettingsSegmented value={scope} options={[{ value: 'project', label: 'Project' }, { value: 'user_global', label: 'Across projects' }]} onChange={onScopeChange} ariaLabel="Select memory scope" />} />
          {scope === 'project' ? <SettingsRow
            title="Project"
            control={<ProjectSwitcher projects={projects} projectId={projectId} allowAll={false} onChange={onProjectChange} />}
          /> : null}
        </div>
      </SettingsGroup>
      <SettingsGroup title="Why this was suggested">
        <div className="flex flex-col gap-2 p-3.5">
          <p className="type-caption text-foreground">{assessment.rationale}</p>
          {assessment.needsRewrite && (
            <div className="flex flex-col gap-1.5">
              <div><SettingsStatus label="Needs rewrite" tone="attention" /></div>
              <p className="type-caption text-muted-foreground">
                {assessment.issues.join(' ')} Rewrite it as an instruction an agent can follow, or dismiss it.
              </p>
            </div>
          )}
          {assessment.scopeNote && <p className="type-caption text-muted-foreground">{assessment.scopeNote}</p>}
        </div>
      </SettingsGroup>
    </>
  );
}
