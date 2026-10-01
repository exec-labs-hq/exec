import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { BackGlyph } from '../../../components/icons/index.js';
import { getCandidate, getMemory, restoreMemory } from '../api/client.js';
import type { CandidateApprovalRelation, CandidateDetail, MemoryRecord, MemoryScopeKind, ProjectSummary } from '../model/types.js';
import { SettingsButton, SettingsError } from '../../settings/public.js';
import { CandidateDraftForm } from '../components/CandidateDraftForm.js';
import { MemoryConfirmDialog } from '../components/MemoryConfirmDialog.js';
import { EvidenceList } from '../components/EvidenceList.js';
import { CandidateRelationDetails } from '../components/CandidateRelationDetails.js';
import { MemoryDetailSkeleton } from '../components/MemoryListSkeleton.js';
import { RestoreTargetDialog } from '../components/RestoreTargetDialog.js';
import { DuplicateResolution } from '../components/DuplicateResolution.js';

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
      relation: CandidateApprovalRelation;
      target_memory_id?: string;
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
  const [pendingRelation, setPendingRelation] = useState<CandidateApprovalRelation | null>(null);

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
      scopeDraft !== data.candidate.scope_kind);

  const approvalUpdates = (relation: CandidateApprovalRelation) => ({
    title: titleDraft.trim(), body: bodyDraft.trim(), scope_kind: scopeDraft,
    scope_id: scopeDraft === 'project' ? scopeIdDraft : null, relation,
    target_memory_id: relation === 'new' ? undefined : data?.candidate.target_memory_id ?? undefined,
  });

  const handleApprove = async (selectedRelation?: CandidateApprovalRelation) => {
    if (scopeDraft === 'project' && !scopeIdDraft) {
      setError('Choose a project for this suggested lesson.');
      return;
    }
    const relation = selectedRelation ?? (data?.candidate.relation === 'possible_duplicate'
      ? null : data?.candidate.relation ?? 'new');
    if (!relation) {
      setError('Choose whether this suggestion is new, adds detail, or replaces the existing memory.');
      return;
    }
    const needsTarget = relation !== 'new';
    if (needsTarget && !data?.candidate.target_memory_id) {
      setError('This suggestion no longer has an existing memory to update. Add it as a new memory instead.');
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
      await onApprove(candidateId, approvalUpdates(relation));
      onBack();
    } catch (err) {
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
      await restoreMemory(target.id);
      setTarget({ ...target, status: 'active' });
      setShowRestoreTarget(false);
      await onApprove(candidateId, approvalUpdates(pendingRelation));
      onBack();
    } catch (err) {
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

  if (loading && !data) {
    return <MemoryDetailSkeleton />;
  }

  if (!data) {
    return (
      <div className="py-8 text-center">
        <p className="type-caption text-danger">{error ?? 'Suggested lesson not found'}</p>
        <button type="button" onClick={onBack} className="mt-4 type-button text-foreground">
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
    <div className="flex flex-col gap-6">
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1.5 self-start type-button text-muted-foreground transition-colors hover:text-foreground"
      >
        <Icon icon={BackGlyph} size="xsm" color="inherit" />
        Review
      </button>

      <div>
        <h1 className="type-display text-foreground">Review suggested lesson</h1>
        <p className="mt-1 type-caption text-muted-foreground">This is not available to coding agents yet.</p>
      </div>

      <CandidateDraftForm candidate={candidate} title={titleDraft} body={bodyDraft} scope={scopeDraft} onTitleChange={setTitleDraft} onBodyChange={setBodyDraft} onScopeChange={setScopeDraft} projectId={scopeIdDraft} projects={projects} onProjectChange={setScopeIdDraft} />

      {error && <SettingsError message={error} />}

      <CandidateRelationDetails candidate={candidate} target={target} />
      {candidate.relation === 'possible_duplicate' ? (
        <DuplicateResolution targetTitle={target?.title ?? 'the existing memory'} busy={isApproving} onResolve={(relation) => void handleApprove(relation)} />
      ) : null}

      <EvidenceList evidence={evidence} onOpenTrajectory={onOpenTrajectory} />

      <div className="mt-2 flex items-center justify-end gap-2">
        <SettingsButton
          label="Dismiss"
          variant="quiet"
          onClick={handleDismissClick}
          disabled={isDismissing || isApproving}
        />
        {candidate.relation !== 'possible_duplicate' ? <SettingsButton label={approveLabel} variant="primary" onClick={() => void handleApprove()} busy={isApproving} disabled={isDismissing} /> : null}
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
