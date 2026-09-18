import { useState } from 'react';

import type { Role, RoleCandidate, RoleInput, Skill } from '../../../orchestration/public.js';
import { SettingsButton } from '../../primitives/public.js';
import { CandidateList } from './CandidateList.js';
import { RoleDetails } from './RoleDetails.js';
import { hasDuplicateFallback, reorderCandidates, type AvailableAgent } from './model.js';

/** Editable user-defined role, including its ordered managed candidates. */
export function RoleEditor({
  role,
  agents,
  skills,
  isDraft,
  onSave,
  onDelete,
}: {
  role: Role;
  agents: AvailableAgent[];
  skills: Skill[];
  isDraft: boolean;
  onSave: (input: RoleInput) => Promise<void>;
  onDelete: (roleId: string) => Promise<void>;
}): React.JSX.Element {
  const [name, setName] = useState(role.name);
  const [summary, setSummary] = useState(role.summary);
  const [instructions, setInstructions] = useState(role.instructions);
  const [skillId, setSkillId] = useState<string | null>(role.skillId);
  const [candidates, setCandidates] = useState<RoleCandidate[]>(role.candidates);
  const [saving, setSaving] = useState(false);
  const routeError = candidates.length === 0
    ? 'Add a primary coding agent before saving this role.'
    : candidates.length > 2
      ? 'Remove extra fallback agents before saving this role.'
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
    setCandidates((current) =>
      current.filter((_, i) => i !== index).map((candidate, position) => ({ ...candidate, position })),
    );
  const setCandidate = (index: number, patch: Partial<RoleCandidate>): void =>
    setCandidates((current) => current.map((candidate, i) => (i === index ? { ...candidate, ...patch } : candidate)));
  const save = async (): Promise<void> => {
    if (routeError) return;
    setSaving(true);
    try {
      await onSave({
        id: isDraft ? null : role.id,
        name,
        summary,
        instructions,
        mutationCapability: role.mutationCapability,
        plannerCapability: role.plannerCapability,
        skillId,
        candidates: candidates.map((candidate) => ({
          interfaceMode: candidate.interfaceMode,
          harnessId: candidate.harnessId,
          modelId: candidate.modelId,
          modelEffort: candidate.modelEffort,
        })),
      });
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="border-t border-border bg-card/40 px-3.5 py-3">
      <div className="grid gap-3">
        <RoleDetails roleId={role.id} name={name} summary={summary} onName={setName} onSummary={setSummary} />
        <label className="grid gap-1">
          <span className="type-hint normal-case tracking-normal text-muted-foreground">What this worker does</span>
          <textarea
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
            rows={4}
            className="w-full rounded-sm border border-border bg-card px-2 py-1.5 type-caption text-foreground outline-none focus:border-border-strong"
          />
        </label>
        <CandidateList candidates={candidates} agents={agents} onAdd={addCandidate} onMove={move} onRemove={removeCandidate} onPatch={setCandidate} />
        {routeError && <p className="type-hint normal-case tracking-normal text-warning">{routeError}</p>}
        <label className="grid gap-1">
          <span className="type-hint normal-case tracking-normal text-muted-foreground">Skill (optional)</span>
          <select aria-label="Referenced skill" value={skillId ?? ''} onChange={(event) => setSkillId(event.target.value || null)} className="h-7 w-full rounded-sm border border-border bg-card px-2 type-caption text-foreground outline-none focus:border-border-strong">
            <option value="">None</option>
            {skills.map((skill) => <option key={skill.id} value={skill.id}>{skill.name}</option>)}
          </select>
        </label>
        <div className="flex items-center justify-between">
          <SettingsButton label={isDraft ? 'Discard' : 'Remove worker role'} variant="danger" onClick={() => void onDelete(role.id)} />
          <SettingsButton label={isDraft ? 'Create' : 'Save'} variant="primary" disabled={routeError !== null} busy={saving} busyLabel="Saving" onClick={() => void save()} />
        </div>
      </div>
    </div>
  );
}
