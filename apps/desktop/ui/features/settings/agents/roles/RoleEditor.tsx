import { useState } from 'react';
import { useLeaveGuard } from '../../../../components/navigation-guard/public.js';
import type { Role, RoleCandidate, RoleInput, SkillSummary } from '../../../orchestration/public.js';
import { SettingsButton, SettingsSegmented } from '../../primitives/public.js';
import { CandidateList } from './CandidateList.js';
import { RoleDetails } from './RoleDetails.js';
import {
  createFallbackCandidate,
  hasDuplicateFallback,
  normalizeRoleCandidate,
  removeCandidateSafely,
  reorderCandidates,
  type AvailableAgent,
} from './model.js';

/** The most characters a role's instructions may hold. */
export const INSTRUCTIONS_MAX_CHARS = 4000;

const ON_OFF = [
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
] as const;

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
  skills: SkillSummary[];
  isDraft: boolean;
  onSave: (input: RoleInput) => Promise<void>;
  onDelete: (roleId: string) => Promise<void>;
}): React.JSX.Element {
  const [name, setName] = useState(role.name);
  const [summary, setSummary] = useState(role.summary);
  const [instructions, setInstructions] = useState(role.instructions);
  const [mutationCapability, setMutationCapability] = useState(role.mutationCapability);
  const [canDelegate, setCanDelegate] = useState(role.canDelegate === true);
  const [skillId, setSkillId] = useState<string | null>(role.skillId);
  const [candidates, setCandidates] = useState<RoleCandidate[]>(() => role.candidates.map((candidate) => normalizeRoleCandidate(candidate, agents)));
  const [saving, setSaving] = useState(false);
  const initialCandidates = role.candidates.map((candidate) => normalizeRoleCandidate(candidate, agents));
  const candidatesChanged = candidates.length !== initialCandidates.length
    || candidates.some((candidate, index) => {
      const initial = initialCandidates[index];
      return !initial
        || candidate.interfaceMode !== initial.interfaceMode
        || candidate.harnessId !== initial.harnessId
        || candidate.modelId !== initial.modelId
        || candidate.modelEffort !== initial.modelEffort;
    });
  const isDirty = name !== role.name
    || summary !== role.summary
    || instructions !== role.instructions
    || mutationCapability !== role.mutationCapability
    || canDelegate !== (role.canDelegate === true)
    || skillId !== role.skillId
    || candidatesChanged;
  useLeaveGuard(async () => (isDirty ? 'unsaved' : 'allow'));
  const routeError = candidates.length === 0
    ? 'Add a primary coding agent before saving this role.'
    : candidates.length > 2
      ? 'Remove extra fallback agents before saving this role.'
      : hasDuplicateFallback(candidates)
        ? 'Choose a different coding agent or model for the fallback.'
        : null;
  const addCandidate = (): void => setCandidates((current) => {
    if (current.length >= 2) return current;
    return [...current, createFallbackCandidate(current[0], agents, current.length)];
  });
  const move = (index: number, delta: number): void =>
    setCandidates((current) => reorderCandidates(current, index, index + delta));
  const removeCandidate = (index: number): void =>
    setCandidates((current) => removeCandidateSafely(current, index));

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
        mutationCapability,
        plannerCapability: role.plannerCapability,
        canDelegate,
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
            maxLength={INSTRUCTIONS_MAX_CHARS}
            rows={4}
            className="w-full rounded-sm border border-border bg-card px-2 py-1.5 type-caption text-foreground outline-none focus:border-border-strong"
          />
          <span className="justify-self-end type-hint normal-case tracking-normal text-muted-foreground">
            {instructions.length.toLocaleString('en-US')} / {INSTRUCTIONS_MAX_CHARS.toLocaleString('en-US')}
          </span>
        </label>
        <div className="flex items-center justify-between gap-3">
          <label className="flex items-center gap-2">
            <span className="type-hint normal-case tracking-normal text-muted-foreground">Access</span>
            <select aria-label="Access" value={mutationCapability} onChange={(event) => setMutationCapability(event.target.value as Role['mutationCapability'])} className="h-7 rounded-sm border border-border bg-card px-2 type-caption text-foreground outline-none focus:border-border-strong">
              <option value="read_only">Read-only</option>
              <option value="mutating">Write</option>
            </select>
          </label>
          <div className="flex items-center gap-2">
            <span className="type-hint normal-case tracking-normal text-muted-foreground">May start its own workers</span>
            <SettingsSegmented ariaLabel="May start its own workers" value={canDelegate ? 'on' : 'off'} options={ON_OFF} onChange={(value) => setCanDelegate(value === 'on')} />
          </div>
        </div>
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
