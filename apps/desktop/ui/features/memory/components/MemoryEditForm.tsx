import type { MemoryScopeKind, ProjectSummary } from '../model/types.js';
import { ProjectSwitcher } from './ProjectSwitcher.js';
import {
  SettingsButton,
  SettingsField,
  SettingsInput,
  SettingsRow,
  SettingsSegmented,
} from '../../settings/public.js';

export interface MemoryEditFormProps {
  titleDraft: string;
  setTitleDraft: (val: string) => void;
  bodyDraft: string;
  setBodyDraft: (val: string) => void;
  labelsDraft: string;
  setLabelsDraft: (val: string) => void;
  appliesWhenDraft: string;
  setAppliesWhenDraft: (val: string) => void;
  refsDraft: string;
  setRefsDraft: (val: string) => void;
  scopeDraft: MemoryScopeKind;
  setScopeDraft: (val: MemoryScopeKind) => void;
  projectId: string | null;
  projects: readonly ProjectSummary[];
  onProjectChange: (projectId: string | null) => void;
  isSaving: boolean;
  saveDisabled?: boolean;
  onCancel: () => void;
  onSave: () => void;
}

export function MemoryEditForm({
  titleDraft,
  setTitleDraft,
  bodyDraft,
  setBodyDraft,
  labelsDraft,
  setLabelsDraft,
  appliesWhenDraft,
  setAppliesWhenDraft,
  refsDraft,
  setRefsDraft,
  scopeDraft,
  setScopeDraft,
  projectId,
  projects,
  onProjectChange,
  isSaving,
  saveDisabled,
  onCancel,
  onSave,
}: MemoryEditFormProps): React.JSX.Element {
  return (
    <div className="flex flex-col gap-3 p-3.5">
      <SettingsField id="edit-title" label="Title">
        <SettingsInput
          id="edit-title"
          value={titleDraft}
          onChange={setTitleDraft}
        />
      </SettingsField>

      <SettingsField id="edit-body" label="Lesson">
        <textarea
          id="edit-body"
          value={bodyDraft}
          onChange={(e) => setBodyDraft(e.target.value)}
          rows={4}
          className="w-full rounded-sm border border-border bg-card p-2 type-caption text-foreground outline-none transition-colors duration-(--duration-fast) placeholder:text-muted-foreground focus:border-border-strong"
        />
      </SettingsField>

      <SettingsField id="edit-labels" label="Labels">
        <SettingsInput
          id="edit-labels"
          value={labelsDraft}
          onChange={setLabelsDraft}
          placeholder="pnpm install"
        />
      </SettingsField>

      <SettingsField id="edit-applies-when" label="Applies when">
        <SettingsInput
          id="edit-applies-when"
          value={appliesWhenDraft}
          onChange={setAppliesWhenDraft}
        />
      </SettingsField>

      <SettingsField id="edit-refs" label="References">
        <SettingsInput
          id="edit-refs"
          value={refsDraft}
          onChange={setRefsDraft}
          placeholder="package.json"
        />
      </SettingsField>

      <SettingsRow
        title="Scope"
        control={
          <SettingsSegmented
            value={scopeDraft}
            options={[
              { value: 'project', label: 'Project' },
              { value: 'user_global', label: 'Across projects' },
            ]}
            onChange={setScopeDraft}
            ariaLabel="Select memory scope"
          />
        }
      />
      {scopeDraft === 'project' ? <SettingsRow
        title="Project"
        control={<ProjectSwitcher projects={projects} projectId={projectId} allowAll={false} onChange={onProjectChange} />}
      /> : null}

      <div className="mt-2 flex items-center justify-end gap-2">
        <SettingsButton
          label="Cancel"
          variant="secondary"
          onClick={onCancel}
          disabled={isSaving}
        />
        <SettingsButton
          label="Save changes"
          variant="primary"
          onClick={onSave}
          busy={isSaving}
          disabled={saveDisabled}
        />
      </div>
    </div>
  );
}
