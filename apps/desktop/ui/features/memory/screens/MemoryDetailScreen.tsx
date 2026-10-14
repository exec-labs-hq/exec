import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { BackGlyph } from '../../../components/icons/index.js';
import { getMemory, updateMemory } from '../api/client.js';
import { ArchivedNotice } from '../components/ArchivedNotice.js';
import { MemoryConfirmDialog } from '../components/MemoryConfirmDialog.js';
import { MemoryEditForm } from '../components/MemoryEditForm.js';
import { MemoryDetailSkeleton } from '../components/MemoryListSkeleton.js';
import { projectDisplayText } from '../model/project-labels.js';
import type { MemoryDetail, MemoryRecord, MemoryScopeKind, ProjectSummary } from '../model/types.js';
import { MemoryMarkdown } from '../components/MemoryMarkdown.js';
import { MemoryConflictNotice } from '../components/MemoryConflictNotice.js';
import { MemoryRecoveryPanel } from '../components/MemoryRecoveryPanel.js';
import { MemoryDetailHeader } from '../components/MemoryDetailHeader.js';
import { MemoryDetailSections } from '../components/MemoryDetailSections.js';
import { useMemoryWriteIntent } from '../runtime/useMemoryWriteIntent.js';
import { useMemoryConflictRecovery } from '../runtime/useMemoryConflictRecovery.js';
import { useMemoryArchive } from '../runtime/useMemoryArchive.js';
import { usePersonMemoryFeedback } from '../runtime/usePersonMemoryFeedback.js';
import {
  SettingsError,
  SettingsGroup,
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
  const operationId = useMemoryWriteIntent();
  const [data, setData] = useState<MemoryDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [showArchiveDialog, setShowArchiveDialog] = useState(false);
  const feedback = usePersonMemoryFeedback(memoryId, setError);
  const [isSaving, setIsSaving] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [bodyDraft, setBodyDraft] = useState('');
  const [labelsDraft, setLabelsDraft] = useState('');
  const [appliesWhenDraft, setAppliesWhenDraft] = useState('');
  const [refsDraft, setRefsDraft] = useState('');
  const [scopeDraft, setScopeDraft] = useState<MemoryScopeKind>('project');
  const [scopeIdDraft, setScopeIdDraft] = useState<string | null>(null);
  const recovery = useMemoryConflictRecovery(async () => {
    const response = await getMemory(memoryId, data?.memory.scope_id ?? projectId);
    setData(response);
    setError(null);
    archive.clearError();
  });
  const readLatest = async () => {
    try { await recovery.refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Memory is unavailable right now.'); }
  };

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await getMemory(memoryId, projectId);
      setData(response);
      feedback.setValue(response.person_feedback ?? null);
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
    readRef: data?.memory.read_ref,
    onError: (cause) => {
      recovery.capture(cause);
      setError(cause instanceof Error ? cause.message : 'Unable to change memory');
      setShowArchiveDialog(false);
    },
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
      const payload = {
        memory_id: memoryId,
        ...(data.memory.read_ref ? { read_ref: data.memory.read_ref } : {}),
        title: titleDraft.trim(),
        body: bodyDraft.trim(),
        labels: splitValues(labelsDraft),
        applies_when: appliesWhenDraft.trim() || null,
        refs: splitValues(refsDraft),
        scope_kind: scopeDraft,
        scope_id: scopeDraft === 'project' ? scopeIdDraft : null,
      };
      const memory = await updateMemory({ ...payload, operation_id: operationId(payload) });
      setData((current) => current ? { ...current, memory } : current);
      setIsEditing(false);
      recovery.reset();
      void refreshHistory(memory);
      if (memory.scope_kind !== data.memory.scope_kind || memory.scope_id !== data.memory.scope_id) {
        onScopeChanged?.(memory.scope_kind === 'project' ? memory.scope_id ?? null : null);
      }
    } catch (cause) {
      recovery.capture(cause);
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

  if (loading && !data) return <MemoryDetailSkeleton />;
  if (!data) {
    return (
      <div className="py-8 text-center">
        <p className="type-caption text-danger">{error ?? 'Memory not found'}</p>
        <button type="button" onClick={onBack} className="interactive-surface mt-4 type-button text-foreground">Go back</button>
      </div>
    );
  }

  const { memory } = data;
  const conflicts = data.recovery_conflicts ?? [];
  const writeDisabled = recovery.needsRead || recovery.reading || conflicts.length > 0;
  const memoryProjectName = projectDisplayText(projects, memory.scope_id)
    ?? (memory.scope_id === projectId ? projectName : null);
  const scopeLabel = memory.scope_kind === 'project' ? (memoryProjectName ?? 'Project') : 'Across projects';
  const archived = memory.status === 'archived';

  return (
    <div className="flex flex-col gap-4 [&>section]:mt-0">
      <button type="button" onClick={onBack} className="flex items-center gap-1.5 self-start type-button text-muted-foreground interactive-surface hover:text-foreground">
        <Icon icon={BackGlyph} size="xsm" color="inherit" />
        Memories
      </button>

      <MemoryDetailHeader memory={memory} userImageUrl={userImageUrl} editing={isEditing} onEdit={() => setIsEditing(true)} />

      {recovery.needsRead
        ? <MemoryConflictNotice message={error} reading={recovery.reading} onRead={() => void readLatest()} />
        : error && <SettingsError message={error} />}
      <MemoryRecoveryPanel conflicts={conflicts} readRef={memory.read_ref} projects={projects} onRead={readLatest} />
      {archived && <ArchivedNotice disabled={writeDisabled} isRestoring={archive.busyAction === 'restore'} onRestore={() => void archive.restore()} />}

      {isEditing && recovery.hasRead && <SettingsGroup title="Latest memory - reconcile your draft before saving"><MemoryMarkdown className="px-4 py-3.5">{memory.body}</MemoryMarkdown></SettingsGroup>}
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
            saveDisabled={writeDisabled}
            onCancel={() => { setIsEditing(false); recovery.reset(); }}
            onSave={() => void handleSave()}
          />
        ) : (
          <MemoryMarkdown className="px-4 py-3.5">{memory.body}</MemoryMarkdown>
        )}
      </SettingsGroup>

      <MemoryDetailSections data={data} scopeLabel={scopeLabel} userImageUrl={userImageUrl}
        feedback={feedback.value} feedbackBusy={feedback.busy} disabled={writeDisabled}
        onFeedback={(rating) => void feedback.submit(rating)} onArchive={() => setShowArchiveDialog(true)} onOpenTrajectory={onOpenTrajectory} />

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
