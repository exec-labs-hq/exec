import { useEffect, useState } from 'react';
import { useLeaveGuard } from '../../../../components/navigation-guard/public.js';
import type { Role, RoleCandidate, RoleInput, SkillSummary } from '../../../orchestration/public.js';
import { SettingsButton, SettingsSegmented } from '../../primitives/public.js';
import { CandidateList } from './CandidateList.js';
import { RoleDetails } from './RoleDetails.js';
import { RouteConflictNotice } from './RouteConflictNotice.js';
import {
  candidatesMatch, createFallbackCandidate, filterCompatibleAgents, normalizeRoleCandidate,
  removeCandidateSafely, reorderCandidates, roleRouteError, type AvailableAgent,
} from './model.js';

/** The most characters a role's instructions may hold. */
export const INSTRUCTIONS_MAX_CHARS = 4000;

const ON_OFF = [
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
] as const;

interface RoleSnapshot {
  name: string;
  summary: string;
  instructions: string;
  mutationCapability: Role['mutationCapability'];
  canDelegate: boolean;
  skillId: string | null;
  candidates: RoleCandidate[];
}

function snapshotOf(role: Role, agents: readonly AvailableAgent[]): RoleSnapshot {
  return {
    name: role.name, summary: role.summary, instructions: role.instructions,
    mutationCapability: role.mutationCapability, canDelegate: role.canDelegate === true, skillId: role.skillId,
    candidates: role.candidates.map((candidate) => normalizeRoleCandidate(candidate, agents)),
  };
}

function snapshotsEqual(left: RoleSnapshot, right: RoleSnapshot): boolean {
  return left.name === right.name && left.summary === right.summary && left.instructions === right.instructions
    && left.mutationCapability === right.mutationCapability && left.canDelegate === right.canDelegate
    && left.skillId === right.skillId && candidatesMatch(left.candidates, right.candidates);
}

/** Editable user-defined role, including its ordered managed candidates. */
export function RoleEditor({
  role, agents, skills, isDraft, onSave, onDelete,
}: {
  role: Role; agents: AvailableAgent[]; skills: SkillSummary[];
  isDraft: boolean; onSave: (input: RoleInput) => Promise<void>; onDelete: (roleId: string) => Promise<void>;
}): React.JSX.Element {
  const [baseline, setBaseline] = useState<RoleSnapshot>(() => snapshotOf(role, agents));
  const [name, setName] = useState(baseline.name);
  const [summary, setSummary] = useState(baseline.summary);
  const [instructions, setInstructions] = useState(baseline.instructions);
  const [mutationCapability, setMutationCapability] = useState(baseline.mutationCapability);
  const [canDelegate, setCanDelegate] = useState(baseline.canDelegate);
  const [skillId, setSkillId] = useState<string | null>(baseline.skillId);
  const [candidates, setCandidates] = useState<RoleCandidate[]>(baseline.candidates);
  const [conflictSnapshot, setConflictSnapshot] = useState<RoleSnapshot | null>(null);
  const [saving, setSaving] = useState(false);

  const currentSnapshot: RoleSnapshot = { name, summary, instructions, mutationCapability, canDelegate, skillId, candidates };
  const isDirty = !snapshotsEqual(currentSnapshot, baseline);
  useLeaveGuard(async () => (isDirty ? 'unsaved' : 'allow'));

  const applySnapshot = (next: RoleSnapshot): void => {
    setBaseline(next); setName(next.name); setSummary(next.summary); setInstructions(next.instructions);
    setMutationCapability(next.mutationCapability); setCanDelegate(next.canDelegate);
    setSkillId(next.skillId); setCandidates(next.candidates); setConflictSnapshot(null);
  };

  useEffect(() => {
    if (isDraft) return;
    const incoming = snapshotOf(role, agents);
    if (snapshotsEqual(incoming, baseline)) return;
    if (!isDirty || snapshotsEqual(incoming, currentSnapshot)) {
      applySnapshot(incoming);
      return;
    }
    setConflictSnapshot(incoming);
  }, [agents, baseline, currentSnapshot, isDirty, isDraft, role]);

  const compatibleAgents = filterCompatibleAgents(agents, mutationCapability);
  const routeError = roleRouteError(
    candidates,
    mutationCapability,
    'Add a primary coding agent before saving this role.',
    'Remove extra fallback agents before saving this role.',
  );
  const addCandidate = (): void => setCandidates((current) => {
    if (current.length >= 2) return current;
    return [...current, createFallbackCandidate(current[0], compatibleAgents, current.length)];
  });
  const move = (index: number, delta: number): void =>
    setCandidates((current) => reorderCandidates(current, index, index + delta));
  const removeCandidate = (index: number): void =>
    setCandidates((current) => removeCandidateSafely(current, index));
  const setCandidate = (index: number, patch: Partial<RoleCandidate>): void =>
    setCandidates((current) => current.map((candidate, i) => (i === index ? { ...candidate, ...patch } : candidate)));

  const save = async (): Promise<void> => {
    if (routeError || conflictSnapshot !== null) return;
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
        {conflictSnapshot !== null && (
          <RouteConflictNotice
            onAdoptSaved={() => applySnapshot(conflictSnapshot)}
            onKeepDraft={() => {
              setBaseline(conflictSnapshot);
              setConflictSnapshot(null);
            }}
          />
        )}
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
        <CandidateList candidates={candidates} agents={compatibleAgents} onAdd={addCandidate} onMove={move} onRemove={removeCandidate} onPatch={setCandidate} />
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
          <SettingsButton label={isDraft ? 'Create' : 'Save'} variant="primary" disabled={routeError !== null || conflictSnapshot !== null} busy={saving} busyLabel="Saving" onClick={() => void save()} />
        </div>
      </div>
    </div>
  );
}
