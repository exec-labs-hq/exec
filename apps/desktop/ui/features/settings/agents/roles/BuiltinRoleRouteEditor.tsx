import { useState } from 'react';

import type { Role, RoleCandidate, RoleInput } from '../../../orchestration/public.js';
import { SettingsButton } from '../../primitives/public.js';
import { CandidateList } from './CandidateList.js';
import { hasDuplicateFallback, reorderCandidates, type AvailableAgent } from './model.js';

/** Edits only the durable agent route of a product-default worker role. */
export function BuiltinRoleRouteEditor({
  role,
  agents,
  onSave,
}: {
  role: Role;
  agents: AvailableAgent[];
  onSave: (input: RoleInput) => Promise<void>;
}): React.JSX.Element {
  const [candidates, setCandidates] = useState<RoleCandidate[]>(role.candidates);
  const [saving, setSaving] = useState(false);
  const routeError = candidates.length === 0
    ? 'Add a primary coding agent before saving this route.'
    : candidates.length > 2
      ? 'Keep one primary coding agent and one fallback.'
      : hasDuplicateFallback(candidates)
        ? 'Choose a different coding agent or model for the fallback.'
        : null;
  const addCandidate = (): void => setCandidates((current) => {
    if (current.length >= 2) return current;
    const primary = current[0] ?? {
      interfaceMode: 'managed' as const,
      harnessId: 'opencode',
    };
    return [...current, {
      position: current.length,
      interfaceMode: primary.interfaceMode,
      harnessId: primary.harnessId,
      modelId: null,
      modelEffort: null,
    }];
  });
  const move = (index: number, delta: number): void =>
    setCandidates((current) => reorderCandidates(current, index, index + delta));
  const removeCandidate = (index: number): void =>
    setCandidates((current) => current.filter((_, candidateIndex) => candidateIndex !== index).map((candidate, position) => ({ ...candidate, position })));
  const patchCandidate = (index: number, patch: Partial<RoleCandidate>): void =>
    setCandidates((current) => current.map((candidate, candidateIndex) => candidateIndex === index ? { ...candidate, ...patch } : candidate));
  const save = async (): Promise<void> => {
    if (routeError) return;
    setSaving(true);
    try {
      await onSave({
        id: role.id,
        name: role.name,
        summary: role.summary,
        instructions: role.instructions,
        mutationCapability: role.mutationCapability,
        plannerCapability: role.plannerCapability,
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
  return (
    <div className="border-t border-border bg-card/40 px-3.5 py-3">
      <div className="grid gap-3">
        <div className="grid gap-1">
          <span className="type-hint normal-case tracking-normal text-muted-foreground">What this worker does</span>
          <p className="whitespace-pre-wrap type-caption text-foreground">{role.instructions}</p>
        </div>
        <CandidateList candidates={candidates} agents={agents} onAdd={addCandidate} onMove={move} onRemove={removeCandidate} onPatch={patchCandidate} />
        {routeError && <p className="type-hint normal-case tracking-normal text-warning">{routeError}</p>}
        <div className="flex justify-end">
          <SettingsButton label="Save agent order" variant="primary" disabled={routeError !== null} busy={saving} busyLabel="Saving" onClick={() => void save()} />
        </div>
      </div>
    </div>
  );
}
