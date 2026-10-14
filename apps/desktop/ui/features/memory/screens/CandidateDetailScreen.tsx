import { useCallback, useEffect, useState } from 'react';
import { getCandidate, getMemory, restoreMemory } from '../api/client.js';
import type { CandidateRelation, CandidateDetail, MemoryRecord, MemoryScopeKind, NoteReadRef, ProjectSummary } from '../model/types.js';
import { SettingsButton, SettingsError } from '../../settings/public.js';
import { CandidateDraftForm } from '../components/CandidateDraftForm.js';
import { CandidateDetailHeader } from '../components/CandidateDetailHeader.js';
import { CandidateComparison } from '../components/CandidateComparison.js';
import { MemoryConfirmDialog } from '../components/MemoryConfirmDialog.js';
import { MemoryConflictNotice } from '../components/MemoryConflictNotice.js';
import { EvidenceList } from '../components/EvidenceList.js';
import { MemoryDetailSkeleton } from '../components/MemoryListSkeleton.js';
import { useMemoryWriteIntent } from '../runtime/useMemoryWriteIntent.js';
import { RestoreTargetDialog } from '../components/RestoreTargetDialog.js';
import { useMemoryConflictRecovery } from '../runtime/useMemoryConflictRecovery.js';

export interface CandidateDetailScreenProps {
  candidateId: string;
  projectId?: string | null;
  projects?: readonly ProjectSummary[];
  onBack: () => void;
  onApprove: (
    candidateId: string,
    updates: {
      title: string;
      body: string;
      scope_kind: MemoryScopeKind;
      scope_id?: string | null;
      relation: CandidateRelation;
      target_memory_id?: string;
      read_ref?: NoteReadRef;
      operation_id?: string;
    },
  ) => Promise<void>;
  onDismiss: (candidateId: string) => Promise<void>;
  onOpenTrajectory?: (trajectoryId: string) => void;
}

export function CandidateDetailScreen({
  candidateId,
  projectId,
  projects = [],
  onBack,
  onApprove,
  onDismiss,
  onOpenTrajectory,
}: CandidateDetailScreenProps): React.JSX.Element {
  const operationId = useMemoryWriteIntent();
  const [data, setData] = useState<CandidateDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [titleDraft, setTitleDraft] = useState('');
  const [bodyDraft, setBodyDraft] = useState('');
  const [scopeDraft, setScopeDraft] = useState<MemoryScopeKind>('project');
  const [scopeIdDraft, setScopeIdDraft] = useState<string | null>(null);
  const [isApproving, setIsApproving] = useState(false);
  const [isDismissing, setIsDismissing] = useState(false);
  const [showDismissModal, setShowDismissModal] = useState(false);
  const [target, setTarget] = useState<MemoryRecord | null>(null);
  const [showRestoreTarget, setShowRestoreTarget] = useState(false);
  const [pendingRelation, setPendingRelation] = useState<CandidateRelation | null>(null);
  const recovery = useMemoryConflictRecovery(async () => {
    if (!data?.candidate.target_memory_id) return;
    const latest = await getMemory(data.candidate.target_memory_id, data.candidate.scope_id);
    setTarget(latest.memory);
    setError(null);
  });
  const readLatest = async () => {
    try { await recovery.refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Memory is unavailable right now.'); }
  };

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await getCandidate(candidateId);
      setData(res);
      setTitleDraft(res.candidate.title);
      setBodyDraft(res.candidate.body);
      setScopeDraft(res.candidate.scope_kind);
      setScopeIdDraft(res.candidate.scope_kind === 'project' ? res.candidate.scope_id ?? null : projectId ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load suggested lesson');
    } finally {
      setLoading(false);
    }
  }, [candidateId, projectId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const targetId = data?.candidate.target_memory_id;
    const targetProjectId = data?.candidate.scope_id;
    setTarget(null);
    if (!targetId) {
      return;
    }
    let cancelled = false;
    void getMemory(targetId, targetProjectId)
      .then((detail) => { if (!cancelled) setTarget(detail.memory); })
      .catch(() => { if (!cancelled) setTarget(null); });
    return () => { cancelled = true; };
  }, [data?.candidate.target_memory_id, data?.candidate.scope_id]);

  const hasEdits =
    data &&
    (titleDraft !== data.candidate.title ||
      bodyDraft !== data.candidate.body ||
      scopeDraft !== data.candidate.scope_kind ||
      (scopeDraft === 'project' && scopeIdDraft !== (data.candidate.scope_id ?? null)));

  const approvalUpdates = (relation: CandidateRelation, readRef = target?.read_ref) => ({
    title: titleDraft.trim(), body: bodyDraft.trim(), scope_kind: scopeDraft,
    scope_id: scopeDraft === 'project' ? scopeIdDraft : null, relation,
    target_memory_id: relation === 'new' ? undefined : data?.candidate.target_memory_id ?? undefined,
    ...(relation !== 'new' && readRef ? { read_ref: readRef } : {}),
  });

  const handleApprove = async () => {
    if (scopeDraft === 'project' && !scopeIdDraft) {
      setError('Choose a project for this suggested lesson.');
      return;
    }
    const relation = data?.candidate.relation;
    if (!relation) return;
    const needsTarget = relation !== 'new';
    if (needsTarget && !data?.candidate.target_memory_id) {
      setError('This suggestion cannot be approved because its existing memory is missing.');
      return;
    }
    if (needsTarget && !target) {
      setError('Read the existing memory before approving this suggestion.');
      return;
    }
    if (needsTarget && target?.status === 'archived') {
      setPendingRelation(relation);
      setShowRestoreTarget(true);
      return;
    }
    try {
      setIsApproving(true);
      setError(null);
      const updates = approvalUpdates(relation);
      await onApprove(candidateId, { ...updates, operation_id: operationId(updates) });
      onBack();
    } catch (err) {
      recovery.capture(err);
      setError(err instanceof Error ? err.message : 'Failed to approve memory');
    } finally {
      setIsApproving(false);
    }
  };

  const restoreAndApprove = async () => {
    if (!target || !pendingRelation) return;
    try {
      setIsApproving(true);
      setError(null);
      const restore = { id: target.id, read_ref: target.read_ref };
      const restored = await restoreMemory(target.id, target.read_ref, operationId(restore));
      setTarget(restored);
      setShowRestoreTarget(false);
      const updates = approvalUpdates(pendingRelation, restored.read_ref);
      await onApprove(candidateId, { ...updates, operation_id: operationId(updates) });
      onBack();
    } catch (err) {
      recovery.capture(err);
      setShowRestoreTarget(false);
      setError(err instanceof Error ? err.message : 'Failed to restore memory');
    } finally {
      setIsApproving(false);
    }
  };

  const handleDismissClick = () => {
    if (hasEdits) {
      setShowDismissModal(true);
    } else {
      void performDismiss();
    }
  };

  const performDismiss = async () => {
    try {
      setIsDismissing(true);
      setError(null);
      await onDismiss(candidateId);
      setShowDismissModal(false);
      onBack();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to dismiss proposal');
    } finally {
      setIsDismissing(false);
    }
  };

  if (loading && !data) return <MemoryDetailSkeleton />;
  if (!data) {
    return (
      <div className="py-8 text-center">
        <p className="type-caption text-danger">{error ?? 'Suggested lesson not found'}</p>
        <button type="button" onClick={onBack} className="interactive-surface mt-4 type-button text-foreground">
          Go back
        </button>
      </div>
    );
  }

  const { candidate, evidence } = data;
  const approveLabel = candidate.relation === 'adds_detail'
    ? 'Add to memory'
    : candidate.relation === 'replaces'
      ? 'Replace memory'
      : 'Approve memory';

  return (
    <div className="flex flex-col gap-4">
      <CandidateDetailHeader candidate={candidate} onBack={onBack} />

      <CandidateDraftForm candidate={candidate} targetTitle={target?.title} title={titleDraft} body={bodyDraft} scope={scopeDraft} onTitleChange={setTitleDraft} onBodyChange={setBodyDraft} onScopeChange={setScopeDraft} projectId={scopeIdDraft} projects={projects} onProjectChange={setScopeIdDraft} />

      {recovery.needsRead
        ? <MemoryConflictNotice message={error} reading={recovery.reading} onRead={() => void readLatest()} />
        : error && <SettingsError message={error} />}

      {candidate.relation && candidate.relation !== 'new' && <CandidateComparison target={target} proposedBody={bodyDraft} />}

      <EvidenceList evidence={evidence} onOpenTrajectory={onOpenTrajectory} />

      <div className="mt-1 flex items-center justify-end gap-2 border-t border-border pt-4">
        <SettingsButton
          label="Dismiss"
          variant="quiet"
          onClick={handleDismissClick}
          disabled={isDismissing || isApproving}
        />
        <SettingsButton label={approveLabel} variant="primary" onClick={() => void handleApprove()} busy={isApproving} disabled={isDismissing || recovery.needsRead || recovery.reading} />
      </div>

      <MemoryConfirmDialog
        isOpen={showDismissModal}
        title="Dismiss this suggested lesson?"
        description="Your edits will be discarded. The original trajectory remains available."
        confirmLabel="Dismiss suggested lesson"
        cancelLabel="Keep reviewing"
        isDanger={false}
        isBusy={isDismissing}
        onConfirm={performDismiss}
        onCancel={() => setShowDismissModal(false)}
      />
      <RestoreTargetDialog
        isOpen={showRestoreTarget}
        targetTitle={target?.title ?? 'this memory'}
        targetArchivedAt={target?.archived_at}
        busy={isApproving}
        onRestore={() => void restoreAndApprove()}
        onKeepArchived={() => {
          setShowRestoreTarget(false);
          void performDismiss();
        }}
        onDismiss={() => setShowRestoreTarget(false)}
      />
    </div>
  );
}
