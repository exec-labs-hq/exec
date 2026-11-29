import { useCallback, useEffect, useState } from 'react';
import { extractHostIdFromId } from '../../../platform/tauri/hosts.js';
import { getMemory, updateMemory } from '../api/client.js';
import { ArchivedNotice } from '../components/ArchivedNotice.js';
import { MemoryConfirmDialog } from '../components/MemoryConfirmDialog.js';
import { MemoryEditForm } from '../components/MemoryEditForm.js';
import { MemoryDetailSkeleton } from '../components/MemoryListSkeleton.js';
import {
  buildMemoryDraftPayload,
  createInitialMemoryDraft,
  draftFromMemoryRecord,
  formatMemoryWriteError,
  memoryErrorMessage,
  validateMemoryDraft,
  type MemoryFormDraft,
} from '../model/draft.js';
import { projectDisplayText } from '../model/project-labels.js';
import type { MemoryDetail, MemoryRecord, ProjectSummary } from '../model/types.js';
import { MemoryMarkdown } from '../components/MemoryMarkdown.js';
import { MemoryConflictNotice } from '../components/MemoryConflictNotice.js';
import { MemoryRecoveryPanel } from '../components/MemoryRecoveryPanel.js';
import { MemoryDetailHeader } from '../components/MemoryDetailHeader.js';
import { MemoryDetailSections } from '../components/MemoryDetailSections.js';
import { useMemoryWriteIntent } from '../runtime/useMemoryWriteIntent.js';
import { useMemoryConflictRecovery } from '../runtime/useMemoryConflictRecovery.js';
import { useMemoryArchive } from '../runtime/useMemoryArchive.js';
import { usePersonMemoryFeedback } from '../runtime/usePersonMemoryFeedback.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { BackLink } from '../components/BackLink.js';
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
  const [draft, setDraft] = useState<MemoryFormDraft>(() => createInitialMemoryDraft(projectId));
  const recovery = useMemoryConflictRecovery(async () => {
    const response = await getMemory(memoryId, data?.memory.scope_id ?? projectId);
    setData(response);
    setError(null);
    archive.clearError();
  });
  const readLatest = async () => {
    try { await recovery.refresh(); }
    catch (cause) { setError(memoryErrorMessage(cause, 'Memory is unavailable right now.')); }
  };

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await getMemory(memoryId, projectId);
      setData(response);
      feedback.setValue(response.person_feedback ?? null);
      setDraft(draftFromMemoryRecord(response.memory, projectId));
    } catch {
      setError('Memory is unavailable right now.');
    } finally {
      setLoading(false);
    }
  }, [memoryId, projectId]);

  const archive = useMemoryArchive({
    memoryId,
    readRef: data?.memory.read_ref,
    onError: (cause) => {
      recovery.capture(cause);
      setError(memoryErrorMessage(cause, 'Unable to change memory'));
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
    const validationError = validateMemoryDraft(draft);
    if (validationError) {
      setError(validationError);
      return;
    }
    try {
      setIsSaving(true);
      setError(null);
      const payload = {
        memory_id: memoryId,
        ...(data.memory.read_ref ? { read_ref: data.memory.read_ref } : {}),
        ...buildMemoryDraftPayload(draft),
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
      setError(formatMemoryWriteError(cause, 'Unable to save memory'));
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
        {error && <ErrorNotice title={error} />}
        <p className="type-caption text-muted-foreground">Memory not found</p>
        <button type="button" onClick={onBack} className="interactive-surface mt-4 type-button text-foreground">Go back</button>
      </div>
    );
  }

  const { memory } = data;
  const hostId = extractHostIdFromId(memory.id);
  const editableProjects = projects.filter((project) => extractHostIdFromId(project.project_id) === hostId);
  const conflicts = data.recovery_conflicts ?? [];
  const writeDisabled = recovery.needsRead || recovery.reading || conflicts.length > 0;
  const memoryProjectName = projectDisplayText(projects, memory.scope_id)
    ?? (memory.scope_id === projectId ? projectName : null);
  const scopeLabel = memory.scope_kind === 'project' ? (memoryProjectName ?? 'Project') : 'Across projects';
  const archived = memory.status === 'archived';

  return (
    <div className="flex flex-col gap-4 [&>section]:mt-0">
      <BackLink label="Memories" onClick={onBack} />

      <MemoryDetailHeader memory={memory} userImageUrl={userImageUrl} editing={isEditing} onEdit={() => setIsEditing(true)} />

      {recovery.needsRead
        ? <MemoryConflictNotice message={error} reading={recovery.reading} onRead={() => void readLatest()} />
        : error && <SettingsError message={error} />}
      <MemoryRecoveryPanel conflicts={conflicts} readRef={memory.read_ref} hostId={hostId} projects={projects} onRead={readLatest} />
      {archived && <ArchivedNotice disabled={writeDisabled} isRestoring={archive.busyAction === 'restore'} onRestore={() => void archive.restore()} />}

      {isEditing && recovery.hasRead && <SettingsGroup title="Latest memory - reconcile your draft before saving"><MemoryMarkdown className="px-4 py-3.5">{memory.body}</MemoryMarkdown></SettingsGroup>}
      <SettingsGroup title="Memory" overflowVisible={isEditing}>
        {isEditing ? (
          <MemoryEditForm
            draft={draft}
            onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
            projects={editableProjects}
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
