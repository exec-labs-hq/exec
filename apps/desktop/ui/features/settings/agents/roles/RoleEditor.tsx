import { useState } from 'react';

import type { Role, RoleCandidate, RoleInput, Skill } from '../../../orchestration/public.js';
import { SettingsButton } from '../../primitives/public.js';
import { CandidateList } from './CandidateList.js';
import { RoleDetails } from './RoleDetails.js';
import { RoleRules } from './RoleRules.js';
import type { AvailableAgent } from './model.js';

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
  const [mutates, setMutates] = useState(role.mutationCapability === 'mutating');
  const [planner, setPlanner] = useState(role.plannerCapability);
  const [candidates, setCandidates] = useState<RoleCandidate[]>(role.candidates);
  const [saving, setSaving] = useState(false);
  const firstAgent = agents[0]?.harnessId ?? 'codex';
  const addCandidate = (): void =>
    setCandidates((current) => [
      ...current,
      { position: current.length, interfaceMode: 'managed', harnessId: firstAgent, modelId: null },
    ]);
  const move = (index: number, delta: number): void =>
    setCandidates((current) => {
      const next = [...current];
      const target = index + delta;
      const moved = next[index];
      const swapped = next[target];
      if (target < 0 || target >= next.length || !moved || !swapped) return current;
      next[index] = swapped;
      next[target] = moved;
      return next.map((candidate, position) => ({ ...candidate, position }));
    });
  const removeCandidate = (index: number): void =>
    setCandidates((current) =>
      current.filter((_, i) => i !== index).map((candidate, position) => ({ ...candidate, position })),
    );
  const setCandidate = (index: number, patch: Partial<RoleCandidate>): void =>
    setCandidates((current) => current.map((candidate, i) => (i === index ? { ...candidate, ...patch } : candidate)));
  const save = async (): Promise<void> => {
    setSaving(true);
    await onSave({
      id: isDraft ? null : role.id,
      name,
      summary,
      instructions,
      mutationCapability: mutates ? 'mutating' : 'read_only',
      plannerCapability: planner,
      skillId,
      candidates: candidates.map((candidate) => ({
        interfaceMode: candidate.interfaceMode,
        harnessId: candidate.harnessId,
        modelId: candidate.modelId,
      })),
    });
    setSaving(false);
  };
  return (
    <div className="border-t border-border bg-card/40 px-3.5 py-3">
      <div className="grid gap-3">
        <RoleDetails roleId={role.id} name={name} summary={summary} onName={setName} onSummary={setSummary} />
        <RoleRules mutates={mutates} planner={planner} onMutates={setMutates} onPlanner={setPlanner} />
        <CandidateList candidates={candidates} agents={agents} onAdd={addCandidate} onMove={move} onRemove={removeCandidate} onPatch={setCandidate} />
        <label className="grid gap-1">
          <span className="type-hint normal-case tracking-normal text-muted-foreground">Skill (optional)</span>
          <select aria-label="Referenced skill" value={skillId ?? ''} onChange={(event) => setSkillId(event.target.value || null)} className="h-7 w-full rounded-sm border border-border bg-card px-2 type-caption text-foreground outline-none focus:border-border-strong">
            <option value="">None</option>
            {skills.map((skill) => <option key={skill.id} value={skill.id}>{skill.name}</option>)}
          </select>
        </label>
        <label className="grid gap-1">
          <span className="type-hint normal-case tracking-normal text-muted-foreground">Instructions</span>
          <textarea
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
            rows={4}
            className="w-full rounded-sm border border-border bg-card px-2 py-1.5 type-caption text-foreground outline-none focus:border-border-strong"
          />
        </label>
        <div className="flex items-center justify-between">
          <SettingsButton label={isDraft ? 'Discard' : 'Remove worker role'} variant="danger" onClick={() => void onDelete(role.id)} />
          <SettingsButton label={isDraft ? 'Create' : 'Save'} variant="primary" busy={saving} busyLabel="Saving" onClick={() => void save()} />
        </div>
      </div>
    </div>
  );
}
