import { EDIT_MEMORY_SUBMIT_LABEL, type MemoryFormDraft } from '../model/draft.js';
import type { ProjectSummary } from '../model/types.js';
import { ProjectSwitcher } from './ProjectSwitcher.js';
import {
  SettingsButton,
  SettingsField,
  SettingsInput,
  SettingsRow,
  SettingsSegmented,
} from '../../settings/public.js';

export interface MemoryEditFormProps {
  draft: MemoryFormDraft;
  onChange: (patch: Partial<MemoryFormDraft>) => void;
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  projects: readonly ProjectSummary[];
  isSaving: boolean;
  saveDisabled?: boolean;
  submitLabel?: string;
  onCancel: () => void;
  onSave: () => void;
}

export function MemoryEditForm({
  draft,
  onChange,
  activeProjectId,
  activeProjectName,
  projects,
  isSaving,
  saveDisabled,
  submitLabel = EDIT_MEMORY_SUBMIT_LABEL,
  onCancel,
  onSave,
}: MemoryEditFormProps): React.JSX.Element {
  return (
    <div className="flex flex-col gap-3 p-3.5">
      <SettingsField id="edit-title" label="Title">
        <SettingsInput
          id="edit-title"
          value={draft.title}
          onChange={(title) => onChange({ title })}
        />
      </SettingsField>

      <SettingsField id="edit-body" label="Lesson">
        <textarea
          id="edit-body"
          value={draft.body}
          onChange={(e) => onChange({ body: e.target.value })}
          rows={4}
          className="w-full rounded-sm border border-border bg-card p-2 type-caption text-foreground outline-none transition-colors duration-(--duration-fast) placeholder:text-muted-foreground focus:border-border-strong"
        />
      </SettingsField>

      <SettingsField id="edit-labels" label="Labels">
        <SettingsInput
          id="edit-labels"
          value={draft.labels}
          onChange={(labels) => onChange({ labels })}
          placeholder="pnpm install"
        />
      </SettingsField>

      <SettingsField id="edit-applies-when" label="Applies when">
        <SettingsInput
          id="edit-applies-when"
          value={draft.appliesWhen}
          onChange={(appliesWhen) => onChange({ appliesWhen })}
        />
      </SettingsField>

      <SettingsField id="edit-refs" label="References" hint="Separate with commas. Spaces are kept inside a reference.">
        <SettingsInput
          id="edit-refs"
          value={draft.refs}
          onChange={(refs) => onChange({ refs })}
          placeholder="package.json"
        />
      </SettingsField>

      <SettingsRow
        title="Scope"
        control={
          <SettingsSegmented
            value={draft.scopeKind}
            options={[
              { value: 'project', label: 'Project' },
              { value: 'user_global', label: 'Across projects' },
            ]}
            onChange={(scopeKind) => onChange({ scopeKind })}
            ariaLabel="Select memory scope"
          />
        }
      />
      {draft.scopeKind === 'project' ? <SettingsRow
        title="Project"
        control={
          <ProjectSwitcher
            projects={projects}
            projectId={draft.scopeId}
            activeProjectId={activeProjectId}
            activeProjectName={activeProjectName}
            allowAll={false}
            onChange={(scopeId) => onChange({ scopeId })}
          />
        }
      /> : null}

      <div className="mt-2 flex items-center justify-end gap-2">
        <SettingsButton
          label="Cancel"
          variant="secondary"
          onClick={onCancel}
          disabled={isSaving}
        />
        <SettingsButton
          label={submitLabel}
          variant="primary"
          onClick={onSave}
          busy={isSaving}
          disabled={saveDisabled}
        />
      </div>
    </div>
  );
}
