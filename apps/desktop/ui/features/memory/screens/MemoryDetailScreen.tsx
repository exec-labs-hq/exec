import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { BackGlyph } from '../../../components/icons/index.js';
import { getMemory, submitMemoryFeedback, updateMemory } from '../api/client.js';
import { ArchivedNotice } from '../components/ArchivedNotice.js';
import { MemoryActor } from '../components/MemoryActor.js';
import { MemoryConfirmDialog } from '../components/MemoryConfirmDialog.js';
import { EvidenceList } from '../components/EvidenceList.js';
import { MemoryEditForm } from '../components/MemoryEditForm.js';
import { MemoryFeedback, type PersonFeedbackChoice } from '../components/MemoryFeedback.js';
import { MemoryHistory } from '../components/MemoryHistory.js';
import { MemoryDetailSkeleton } from '../components/MemoryListSkeleton.js';
import { MemoryLines } from '../components/MemoryLines.js';
import { projectDisplayText } from '../model/project-labels.js';
import type { FeedbackRating, MemoryDetail, MemoryRecord, MemoryScopeKind, ProjectSummary } from '../model/types.js';
import { MemoryMarkdown } from '../components/MemoryMarkdown.js';
import { useMemoryArchive } from '../runtime/useMemoryArchive.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
  SettingsRow,
  SettingsStatus,
} from '../../settings/public.js';

export interface MemoryDetailScreenProps {
  memoryId: string;
  userImageUrl?: string | null;
  projectId?: string | null;
  projectName?: string | null;
  projects?: readonly ProjectSummary[];
  onBack: () => void;
  onOpenTrajectory: (trajectoryId: string) => void;
  onScopeChanged?: (projectId: string | null) => void;
}

function splitValues(value: string): string[] {
  return value.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
}

export function MemoryDetailScreen({
  memoryId,
  userImageUrl,
  projectId,
  projectName,
  projects = [],
  onBack,
  onOpenTrajectory,
  onScopeChanged,
}: MemoryDetailScreenProps): React.JSX.Element {
  const [data, setData] = useState<MemoryDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [showArchiveDialog, setShowArchiveDialog] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackRating | null>(null);
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [bodyDraft, setBodyDraft] = useState('');
  const [labelsDraft, setLabelsDraft] = useState('');
  const [appliesWhenDraft, setAppliesWhenDraft] = useState('');
  const [refsDraft, setRefsDraft] = useState('');
  const [scopeDraft, setScopeDraft] = useState<MemoryScopeKind>('project');
  const [scopeIdDraft, setScopeIdDraft] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await getMemory(memoryId, projectId);
      setData(response);
      setFeedback(response.person_feedback ?? null);
      setTitleDraft(response.memory.title);
      setBodyDraft(response.memory.body);
      setLabelsDraft(response.memory.labels.join(' '));
      setAppliesWhenDraft(response.memory.applies_when ?? '');
      setRefsDraft(response.memory.refs.join(' '));
      setScopeDraft(response.memory.scope_kind);
      setScopeIdDraft(response.memory.scope_kind === 'project' ? response.memory.scope_id ?? null : projectId ?? null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Memory is unavailable right now.');
    } finally {
      setLoading(false);
    }
  }, [memoryId, projectId]);

  const archive = useMemoryArchive({
    memoryId,
    onChanged: (memory) => {
      setData((current) => current ? { ...current, memory } : current);
      void loadData();
    },
  });

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSave = async () => {
    if (!data) return;
    if (scopeDraft === 'project' && !scopeIdDraft) {
      setError('Choose a project for this memory.');
      return;
    }
    try {
      setIsSaving(true);
      setError(null);
      const memory = await updateMemory({
        memory_id: memoryId,
        title: titleDraft.trim(),
        body: bodyDraft.trim(),
        labels: splitValues(labelsDraft),
        applies_when: appliesWhenDraft.trim() || null,
        refs: splitValues(refsDraft),
        scope_kind: scopeDraft,
        scope_id: scopeDraft === 'project' ? scopeIdDraft : null,
      });
      setData((current) => current ? { ...current, memory } : current);
      setIsEditing(false);
      void refreshHistory(memory);
      if (memory.scope_kind !== data.memory.scope_kind || memory.scope_id !== data.memory.scope_id) {
        onScopeChanged?.(memory.scope_kind === 'project' ? memory.scope_id ?? null : null);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save memory');
    } finally {
      setIsSaving(false);
    }
  };

  /** Reloads History after an edit; the saved record stays authoritative. */
  const refreshHistory = async (saved: MemoryRecord) => {
    try {
      const response = await getMemory(memoryId, saved.scope_kind === 'project' ? saved.scope_id ?? null : projectId);
      setData((current) => current ? { ...current, events: response.events } : current);
    } catch {
      // History catches up on the next open; the edit itself already succeeded.
    }
  };

  const handleFeedback = async (rating: PersonFeedbackChoice) => {
    try {
      setFeedbackBusy(true);
      setError(null);
      await submitMemoryFeedback({ memory_id: memoryId, rating });
      setFeedback(rating);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to record feedback');
    } finally {
      setFeedbackBusy(false);
    }
  };

  if (loading && !data) return <MemoryDetailSkeleton />;
  if (!data) {
    return (
      <div className="py-8 text-center">
        <p className="type-caption text-danger">{error ?? 'Memory not found'}</p>
        <button type="button" onClick={onBack} className="mt-4 type-button text-foreground">Go back</button>
      </div>
    );
  }

  const { memory, evidence, events } = data;
  const memoryProjectName = projectDisplayText(projects, memory.scope_id)
    ?? (memory.scope_id === projectId ? projectName : null);
  const scopeLabel = memory.scope_kind === 'project' ? (memoryProjectName ?? 'Project') : 'Across projects';
  const archived = memory.status === 'archived';

  return (
    <div className="flex flex-col gap-4 [&>section]:mt-0">
      <button type="button" onClick={onBack} className="flex items-center gap-1.5 self-start type-button text-muted-foreground hover:text-foreground">
        <Icon icon={BackGlyph} size="xsm" color="inherit" />
        Memories
      </button>

      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="type-display text-foreground">{memory.title}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <MemoryActor actor={memory.created_by} userImageUrl={userImageUrl} />
            <SettingsStatus label={archived ? 'Archived' : 'Active'} tone="neutral" />
          </div>
        </div>
        {!archived && !isEditing && <SettingsButton label="Edit" variant="secondary" onClick={() => setIsEditing(true)} />}
      </div>

      {error && <SettingsError message={error} />}
      {archived && <ArchivedNotice isRestoring={archive.busyAction === 'restore'} onRestore={() => void archive.restore()} />}

      <SettingsGroup title="Memory">
        {isEditing ? (
          <MemoryEditForm
            titleDraft={titleDraft}
            setTitleDraft={setTitleDraft}
            bodyDraft={bodyDraft}
            setBodyDraft={setBodyDraft}
            labelsDraft={labelsDraft}
            setLabelsDraft={setLabelsDraft}
            appliesWhenDraft={appliesWhenDraft}
            setAppliesWhenDraft={setAppliesWhenDraft}
            refsDraft={refsDraft}
            setRefsDraft={setRefsDraft}
            scopeDraft={scopeDraft}
            setScopeDraft={setScopeDraft}
            projectId={scopeIdDraft}
            projects={projects}
            onProjectChange={setScopeIdDraft}
            isSaving={isSaving}
            onCancel={() => setIsEditing(false)}
            onSave={() => void handleSave()}
          />
        ) : (
          <MemoryMarkdown className="px-4 py-3.5">{memory.body}</MemoryMarkdown>
        )}
      </SettingsGroup>

      <SettingsGroup title="Details">
        <SettingsRow title="Scope" control={<SettingsStatus label={scopeLabel} tone="neutral" />} />
        <SettingsRow title="Labels" control={<MemoryLines lines={memory.labels} emptyLabel="None" />} />
        {memory.applies_when && <SettingsRow title="Applies when" control={<span className="type-caption text-foreground">{memory.applies_when}</span>} />}
        <SettingsRow title="References" control={<MemoryLines lines={memory.refs} emptyLabel="None" />} />
      </SettingsGroup>

      <SettingsGroup title="History"><MemoryHistory events={events} userImageUrl={userImageUrl} /></SettingsGroup>

      <EvidenceList evidence={evidence} onOpenTrajectory={onOpenTrajectory} />

      {!archived && (
        <>
          <MemoryFeedback value={feedback} busy={feedbackBusy} onChange={(rating) => void handleFeedback(rating)} />
          {memory.status !== 'superseded' && (
            <SettingsGroup title="Manage">
              <SettingsRow
                title="Archive memory"
                description="Agents stop seeing it."
                control={<SettingsButton label="Archive" variant="primary" onClick={() => setShowArchiveDialog(true)} />}
              />
            </SettingsGroup>
          )}
        </>
      )}

      <MemoryConfirmDialog
        isOpen={showArchiveDialog}
        title="Archive this memory?"
        description="Agents will stop seeing it and can't add it again. You can restore it any time."
        confirmLabel="Archive"
        isDanger={false}
        isBusy={archive.busyAction === 'archive'}
        error={archive.error}
        onConfirm={async () => {
          const result = await archive.archive();
          if (result) setShowArchiveDialog(false);
        }}
        onCancel={() => setShowArchiveDialog(false)}
      />
    </div>
  );
}
