import { useEffect, useState } from 'react';

import { useLeaveGuard } from '../../../../components/navigation-guard/public.js';
import type { Role, RoleCandidate, RoleInput } from '../../../orchestration/public.js';
import { SettingsButton } from '../../primitives/public.js';
import { CandidateList } from './CandidateList.js';
import { RouteConflictNotice } from './RouteConflictNotice.js';
import {
  candidatesMatch,
  createFallbackCandidate,
  filterCompatibleAgents,
  normalizeRoleCandidate,
  removeCandidateSafely,
  reorderCandidates,
  roleRouteError,
  type AvailableAgent,
} from './model.js';

/** Edits only the durable agent route of a product-default worker role. */
export function BuiltinRoleRouteEditor({
  role,
  agents,
  onSave,
  onReset,
}: {
  role: Role;
  agents: AvailableAgent[];
  onSave: (input: RoleInput) => Promise<void>;
  onReset?: (roleId: string) => Promise<void>;
}): React.JSX.Element {
  const compatibleAgents = filterCompatibleAgents(agents, role.mutationCapability);
  const incoming = role.candidates.map((candidate) => normalizeRoleCandidate(candidate, agents));
  const [baseline, setBaseline] = useState<RoleCandidate[]>(incoming);
  const [candidates, setCandidates] = useState<RoleCandidate[]>(incoming);
  const [conflictCandidates, setConflictCandidates] = useState<RoleCandidate[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);

  const isDirty = !candidatesMatch(candidates, baseline);
  useLeaveGuard(async () => (isDirty ? 'unsaved' : 'allow'));

  useEffect(() => {
    const nextIncoming = role.candidates.map((candidate) => normalizeRoleCandidate(candidate, agents));
    if (candidatesMatch(nextIncoming, baseline)) return;
    if (!isDirty || candidatesMatch(nextIncoming, candidates)) {
      setBaseline(nextIncoming);
      setCandidates(nextIncoming);
      setConflictCandidates(null);
      return;
    }
    setConflictCandidates(nextIncoming);
  }, [agents, baseline, candidates, isDirty, role.candidates]);

  const routeError = roleRouteError(
    candidates,
    role.mutationCapability,
    'Add a primary coding agent before saving this route.',
    'Keep one primary coding agent and one fallback.',
  );

  const addCandidate = (): void => setCandidates((current) => {
    if (current.length >= 2) return current;
    return [...current, createFallbackCandidate(current[0], compatibleAgents, current.length)];
  });
  const move = (index: number, delta: number): void =>
    setCandidates((current) => reorderCandidates(current, index, index + delta));
  const removeCandidate = (index: number): void =>
    setCandidates((current) => removeCandidateSafely(current, index));
  const patchCandidate = (index: number, patch: Partial<RoleCandidate>): void =>
    setCandidates((current) => current.map((candidate, candidateIndex) => candidateIndex === index ? { ...candidate, ...patch } : candidate));

  const save = async (): Promise<void> => {
    if (routeError || conflictCandidates !== null) return;
    setSaving(true);
    try {
      await onSave({
        id: role.id,
        name: role.name,
        summary: role.summary,
        instructions: role.instructions,
        mutationCapability: role.mutationCapability,
        plannerCapability: role.plannerCapability,
        canDelegate: role.canDelegate === true,
        skillId: role.skillId,
        candidates: candidates.map(({ interfaceMode, harnessId, modelId, modelEffort }) => ({
          interfaceMode,
          harnessId,
          modelId,
          modelEffort,
        })),
      });
    } finally {
      setSaving(false);
    }
  };

  const reset = async (): Promise<void> => {
    if (!onReset) return;
    setResetting(true);
    try {
      setConflictCandidates(null);
      setBaseline(candidates);
      await onReset(role.id);
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="border-t border-border bg-card/40 px-3.5 py-3">
      <div className="grid gap-3">
        <div className="grid gap-1">
          <div className="flex items-center justify-between gap-2">
            <span className="type-hint normal-case tracking-normal text-muted-foreground">What this worker does</span>
            {role.routeDegraded ? (
              <span className="type-hint normal-case tracking-normal text-warning">Automatic fallback</span>
            ) : role.routeCustomized ? (
              <span className="type-hint normal-case tracking-normal text-muted-foreground">Saved route</span>
            ) : null}
          </div>
          <p className="whitespace-pre-wrap type-caption text-foreground">{role.instructions}</p>
        </div>
        {conflictCandidates !== null && (
          <RouteConflictNotice
            onAdoptSaved={() => {
              setBaseline(conflictCandidates);
              setCandidates(conflictCandidates);
              setConflictCandidates(null);
            }}
            onKeepDraft={() => {
              setBaseline(conflictCandidates);
              setConflictCandidates(null);
            }}
          />
        )}
        <CandidateList
          candidates={candidates}
          agents={compatibleAgents}
          onAdd={addCandidate}
          onMove={move}
          onRemove={removeCandidate}
          onPatch={patchCandidate}
        />
        {routeError && (candidates.length > 0 || compatibleAgents.length > 0) && (
          <p className="type-hint normal-case tracking-normal text-warning">{routeError}</p>
        )}
        <div className="flex items-center justify-end gap-2">
          {role.routeCustomized && onReset && (
            <SettingsButton
              label="Reset to automatic"
              variant="secondary"
              disabled={saving}
              busy={resetting}
              busyLabel="Resetting"
              onClick={() => void reset()}
            />
          )}
          <SettingsButton
            label="Save"
            variant="primary"
            disabled={routeError !== null || conflictCandidates !== null || resetting}
            busy={saving}
            busyLabel="Saving"
            onClick={() => void save()}
          />
        </div>
      </div>
    </div>
  );
}
