/**
 * Skills published by a team for compatible coding agents.
 *
 * Skills come in two kinds: the built-in product skills Exec publishes for
 * discovery, and skills a person authored. Both open in a read-only viewer;
 * authored ones can be created, edited, published, and removed in place.
 *
 * Worker roles are rendered by the exported group below within Agent Settings,
 * where their agent routes and file-change intent belong.
 *
 * Feature: `planning/features/2026-09-13-default-managed-chat-orchestration.md`.
 */
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Markdown } from '@astryxdesign/core/Markdown';
import {
  getHarnessInventory,
  orchestrationBuiltinRoles,
  orchestrationDeleteRole,
  orchestrationDeleteSkill,
  orchestrationInstallSkills,
  orchestrationKnownModels,
  orchestrationListRoles,
  orchestrationListSkills,
  orchestrationPublishSkill,
  orchestrationReadSkill,
  orchestrationSaveRole,
  orchestrationSaveSkill,
  orchestrationSkillStatus,
} from '../shared/ipc.js';
import type {
  Role,
  RoleCandidate,
  RoleInput,
  Skill,
  SkillInstallation,
} from '../shared/orchestration-types.js';
import { BackGlyph, ChevronDownGlyph, ChevronRightGlyph, ToolGlyph } from '../shared/icons.js';
import { HarnessIcon } from './HarnessIcon.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsInput,
  SettingsSegmented,
  SettingsStatus,
} from './settings/SettingsPrimitives.js';

const ON_OFF = [
  { value: 'off', label: 'Off' },
  { value: 'on', label: 'On' },
] as const;

interface AvailableAgent {
  harnessId: string;
  displayName: string;
}

/** What the read-only viewer is currently showing. */
type ViewerTarget =
  | { kind: 'builtin'; label: string; name: string }
  | { kind: 'user'; label: string; body: string };

export function SkillsSettingsPage(): React.JSX.Element {
  const [userSkills, setUserSkills] = useState<Skill[]>([]);
  const [builtInStatus, setBuiltInStatus] = useState<SkillInstallation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [viewer, setViewer] = useState<ViewerTarget | null>(null);

  const load = async (): Promise<void> => {
    try {
      const [nextSkills, nextStatus] = await Promise.all([
        orchestrationListSkills(),
        orchestrationSkillStatus(),
      ]);
      setUserSkills(nextSkills);
      setBuiltInStatus(nextStatus);
      setError(null);
    } catch {
      setError('Skills are unavailable right now.');
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const repair = async (): Promise<void> => {
    setRepairing(true);
    try {
      setBuiltInStatus(await orchestrationInstallSkills());
    } catch {
      setError('Exec could not publish its skills.');
    } finally {
      setRepairing(false);
    }
  };

  const statusByName = useMemo(() => groupStatus(builtInStatus), [builtInStatus]);

  if (viewer) {
    return <SkillViewer target={viewer} onBack={() => setViewer(null)} />;
  }

  return (
    <>
      <SettingsHeader
        id="skills-heading"
        title="Skills"
        description="The skills your workspace publishes for compatible coding agents."
        icon={ToolGlyph}
      />

      {error && <SettingsError message={error} />}

      <SettingsGroup
        title="Exec skills"
        labelledBy="exec-skills-heading"
        action={
          <SettingsButton label="Repair" variant="quiet" busy={repairing} busyLabel="Publishing" onClick={() => void repair()} />
        }
      >
        {BUILTIN_SKILLS.map((skill) => (
          <SkillRow
            key={skill.name}
            title={skill.label}
            description={skill.description}
            status={<SkillStatus installs={statusByName.get(skill.name) ?? []} />}
            onOpen={() => setViewer({ kind: 'builtin', label: skill.label, name: skill.name })}
          />
        ))}
      </SettingsGroup>

      <UserSkills
        skills={userSkills}
        onChanged={load}
        onView={(skill) => setViewer({ kind: 'user', label: skill.name, body: skill.body })}
        onError={setError}
      />
    </>
  );
}

const DRAFT_ROLE_ID = '__draft__';

/**
 * Worker role management belongs with agent configuration. Built-in defaults
 * are local and always visible; organization roles and referenced skills load
 * opportunistically without hiding those defaults when the workspace is offline.
 */
export function WorkerRolesSettingsGroup(): React.JSX.Element {
  const [roles, setRoles] = useState<Role[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [agents, setAgents] = useState<AvailableAgent[]>([]);
  const [expandedRoleId, setExpandedRoleId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async (): Promise<void> => {
    try {
      setRoles(await orchestrationBuiltinRoles());
      setError(null);
    } catch {
      setError('Worker roles are unavailable right now.');
      return;
    }
    try {
      const [userRoles, nextSkills] = await Promise.all([
        orchestrationListRoles(),
        orchestrationListSkills(),
      ]);
      setRoles((builtins) => [...builtins.filter((role) => role.builtIn), ...userRoles].sort(sortRoles));
      setSkills(nextSkills);
    } catch {
      // The built-ins above are still useful when the organization is offline.
      setSkills([]);
    }
  };

  useEffect(() => {
    void load();
    getHarnessInventory()
      .then((inventory) =>
        setAgents(inventory.items.map((item) => ({ harnessId: item.harnessId, displayName: item.displayName }))),
      )
      .catch(() => setAgents([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveRole = async (input: RoleInput): Promise<void> => {
    try {
      const saved = await orchestrationSaveRole(input);
      setRoles((current) => {
        const without = current.filter((role) => role.id !== saved.id && role.id !== DRAFT_ROLE_ID);
        return [...without, saved].sort(sortRoles);
      });
      setExpandedRoleId(saved.id);
      setError(null);
    } catch (caught) {
      setError(messageOf(caught, 'That role could not be saved.'));
    }
  };

  const deleteRole = async (roleId: string): Promise<void> => {
    if (roleId === DRAFT_ROLE_ID) {
      setRoles((current) => current.filter((role) => role.id !== DRAFT_ROLE_ID));
      setExpandedRoleId(null);
      return;
    }
    try {
      await orchestrationDeleteRole(roleId);
      setRoles((current) => current.filter((role) => role.id !== roleId));
      setExpandedRoleId(null);
    } catch (caught) {
      setError(messageOf(caught, 'That role could not be removed.'));
    }
  };

  const openDraft = (from?: Role): void => {
    const draft: Role = {
      id: DRAFT_ROLE_ID,
      builtIn: false,
      slug: '',
      name: from ? `${from.name} copy` : 'New worker role',
      summary: from?.summary ?? '',
      instructions: from?.instructions ?? '',
      mutationCapability: from?.mutationCapability ?? 'read_only',
      plannerCapability: from?.plannerCapability ?? false,
      skillId: from?.skillId ?? null,
      candidates: from ? from.candidates.map((candidate) => ({ ...candidate })) : [],
    };
    setRoles((current) => [...current.filter((role) => role.id !== DRAFT_ROLE_ID), draft].sort(sortRoles));
    setExpandedRoleId(DRAFT_ROLE_ID);
  };

  return (
    <>
      {error && <SettingsError message={error} />}
      <SettingsGroup
        title="Worker roles"
        labelledBy="roles-heading"
        action={<SettingsButton label="New worker role" variant="quiet" onClick={() => openDraft()} />}
      >
        {roles.length === 0 ? (
          <div className="px-3.5 py-4">
            <p className="type-caption font-medium text-foreground">No worker roles yet.</p>
            <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">
              Create a worker role to give a delegated worker a job and an ordered list of coding agents.
            </p>
          </div>
        ) : (
          roles.map((role) => (
            <RoleRow
              key={role.id}
              role={role}
              agents={agents}
              skills={skills}
              expanded={expandedRoleId === role.id}
              onToggle={() => setExpandedRoleId((current) => (current === role.id ? null : role.id))}
              onSave={saveRole}
              onDelete={deleteRole}
              onDuplicate={() => openDraft(role)}
            />
          ))
        )}
      </SettingsGroup>
    </>
  );
}

const BUILTIN_SKILLS = [
  { name: 'exec-orchestrator', label: 'Orchestrator', description: 'How a chat delegates and coordinates worker chats.' },
  { name: 'exec-worker', label: 'Worker', description: 'How a delegated worker chat behaves.' },
] as const;

/** A skill row: title and description on the left, status and a chevron. */
function SkillRow({
  title,
  description,
  status,
  onOpen,
  actions,
}: {
  title: string;
  description: string;
  status?: React.ReactNode;
  onOpen: () => void;
  actions?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="group flex items-center gap-2.5 px-3.5 py-3">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm">
        <span className="min-w-0 flex-1">
          <span className="block truncate type-caption font-medium text-foreground">{title}</span>
          <span className="block truncate type-hint normal-case tracking-normal text-muted-foreground">{description}</span>
        </span>
        {status}
        <span aria-hidden="true" className="flex shrink-0 text-muted-foreground transition-[color,transform] duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground">
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      </button>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </div>
  );
}

function UserSkills({
  skills,
  onChanged,
  onView,
  onError,
}: {
  skills: Skill[];
  onChanged: () => Promise<void>;
  onView: (skill: Skill) => void;
  onError: (message: string) => void;
}): React.JSX.Element {
  const [editing, setEditing] = useState<{ id: string | null; name: string; body: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const save = async (): Promise<void> => {
    if (!editing) return;
    try {
      await orchestrationSaveSkill({ id: editing.id, name: editing.name, body: editing.body });
      setEditing(null);
      await onChanged();
    } catch (caught) {
      onError(messageOf(caught, 'That skill could not be saved.'));
    }
  };

  const remove = async (skillId: string): Promise<void> => {
    try {
      await orchestrationDeleteSkill(skillId);
      await onChanged();
    } catch (caught) {
      onError(messageOf(caught, 'That skill could not be removed.'));
    }
  };

  const publish = async (skillId: string): Promise<void> => {
    setBusyId(skillId);
    try {
      await orchestrationPublishSkill(skillId);
    } catch (caught) {
      onError(messageOf(caught, 'That skill could not be published.'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <SettingsGroup
      title="Your skills"
      labelledBy="user-skills-heading"
      action={
        <SettingsButton
          label="Create skill"
          variant="quiet"
          onClick={() => setEditing({ id: null, name: '', body: '' })}
        />
      }
    >
      {editing && (
        <div className="border-b border-border bg-card/40 px-3.5 py-3">
          <SkillEditor
            value={editing}
            onChange={setEditing}
            onCancel={() => setEditing(null)}
            onSave={save}
          />
        </div>
      )}
      {skills.length === 0 && !editing ? (
        <div className="px-3.5 py-4">
          <p className="type-caption font-medium text-foreground">No skills yet.</p>
          <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">
            Write a skill to reuse the same instructions across roles, and publish it for compatible agents.
          </p>
        </div>
      ) : (
        skills.map((skill) =>
          editing?.id === skill.id ? null : (
            <SkillRow
              key={skill.id}
              title={skill.name}
              description={firstLine(skill.body)}
              onOpen={() => onView(skill)}
              actions={
                <>
                  <SettingsButton
                    label="Publish"
                    variant="quiet"
                    busy={busyId === skill.id}
                    busyLabel="Publishing"
                    onClick={() => void publish(skill.id)}
                  />
                  <SettingsButton
                    label="Edit"
                    variant="quiet"
                    onClick={() => setEditing({ id: skill.id, name: skill.name, body: skill.body })}
                  />
                  <SettingsButton label="Remove" variant="danger" onClick={() => void remove(skill.id)} />
                </>
              }
            />
          ),
        )
      )}
    </SettingsGroup>
  );
}

function SkillEditor({
  value,
  onChange,
  onCancel,
  onSave,
}: {
  value: { id: string | null; name: string; body: string };
  onChange: (next: { id: string | null; name: string; body: string }) => void;
  onCancel: () => void;
  onSave: () => Promise<void>;
}): React.JSX.Element {
  const [saving, setSaving] = useState(false);
  return (
    <div className="grid gap-2.5">
      <label className="grid gap-1">
        <span className="type-hint normal-case tracking-normal text-muted-foreground">Name</span>
        <SettingsInput id="skill-name" value={value.name} onChange={(name) => onChange({ ...value, name })} />
      </label>
      <label className="grid gap-1">
        <span className="type-hint normal-case tracking-normal text-muted-foreground">Instructions (Markdown)</span>
        <textarea
          value={value.body}
          onChange={(event) => onChange({ ...value, body: event.target.value })}
          rows={8}
          className="w-full rounded-sm border border-border bg-card px-2 py-1.5 type-transcript font-mono text-foreground outline-none focus:border-border-strong"
        />
      </label>
      <div className="flex items-center justify-end gap-1.5">
        <SettingsButton label="Cancel" variant="quiet" onClick={onCancel} />
        <SettingsButton
          label={value.id ? 'Save' : 'Create'}
          variant="primary"
          busy={saving}
          busyLabel="Saving"
          onClick={() => {
            setSaving(true);
            void onSave().finally(() => setSaving(false));
          }}
        />
      </div>
    </div>
  );
}

/**
 * A read-only view of one skill's Markdown, opened from its row.
 *
 * A quiet back control sits above the title, the title reads as a title rather
 * than "<name> skill", and there is no hard rule under it. It scrolls with the
 * settings pane like every other page, so there is no nested scroll to fight.
 */
function SkillViewer({ target, onBack }: { target: ViewerTarget; onBack: () => void }): React.JSX.Element {
  const [body, setBody] = useState<string | null>(target.kind === 'user' ? target.body : null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (target.kind === 'user') {
      setBody(target.body);
      return;
    }
    let live = true;
    orchestrationReadSkill(target.name)
      .then((value) => {
        if (live) setBody(value);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [target]);

  return (
    <div>
      <button
        type="button"
        onClick={onBack}
        className="-ml-1 flex items-center gap-1 rounded-sm px-1 py-0.5 type-hint normal-case tracking-normal text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon icon={BackGlyph} size="xsm" color="inherit" />
        Skills
      </button>
      <h1 className="mt-2 type-display text-foreground">{target.label}</h1>
      <p className="mt-0.5 type-hint normal-case tracking-normal text-muted-foreground">
        {target.kind === 'builtin' ? 'Built-in Exec skill' : 'Your skill'}
      </p>
      <div className="mt-5">
        {failed ? (
          <SettingsError message="This skill could not be read." />
        ) : body === null ? (
          <p className="type-caption text-muted-foreground">Loading…</p>
        ) : (
          <div className="max-w-[640px] text-[13px] leading-relaxed text-foreground">
            <Markdown>{body}</Markdown>
          </div>
        )}
      </div>
    </div>
  );
}

function SkillStatus({ installs }: { installs: SkillInstallation[] }): React.JSX.Element {
  if (installs.length === 0) return <SettingsStatus label="Not published" tone="neutral" />;
  const conflict = installs.find((install) => install.state === 'conflict');
  if (conflict) return <SettingsStatus label={`Left unchanged in ${destinationLabel(conflict.destination)}`} tone="attention" />;
  const installed = installs.filter((install) => install.state === 'installed');
  if (installed.length > 0) {
    return (
      <SettingsStatus
        label={`Installed for ${installed.map((i) => destinationLabel(i.destination)).join(' and ')}`}
        tone="success"
      />
    );
  }
  return <SettingsStatus label="Unavailable" tone="danger" />;
}

const INTENT_OPTIONS = [
  { value: 'read', label: 'Reads and reviews' },
  { value: 'write', label: 'Changes files' },
] as const;

/** A model picker for one managed candidate: the agent's known models plus its
 *  own default. Session-less and best-effort, so an unseen agent shows only the
 *  default and the worker uses whatever the agent picks. */
function ModelSelect({
  harnessId,
  value,
  index,
  onChange,
}: {
  harnessId: string;
  value: string | null;
  index: number;
  onChange: (modelId: string | null) => void;
}): React.JSX.Element {
  const [models, setModels] = useState<Array<{ modelId: string; displayName: string }>>([]);
  useEffect(() => {
    let live = true;
    orchestrationKnownModels(harnessId)
      .then((next) => {
        if (live) setModels(next);
      })
      .catch(() => {
        if (live) setModels([]);
      });
    return () => {
      live = false;
    };
  }, [harnessId]);
  const hasValue = value != null && value.length > 0;
  const known = hasValue && models.some((model) => model.modelId === value);
  return (
    <select
      aria-label={`Model for agent ${index + 1}`}
      value={value ?? ''}
      onChange={(event) => onChange(event.target.value || null)}
      className="h-7 w-40 shrink-0 rounded-sm border border-border bg-card px-2 type-caption text-foreground outline-none focus:border-border-strong"
    >
      <option value="">Default model</option>
      {models.map((model) => (
        <option key={model.modelId} value={model.modelId}>{model.displayName}</option>
      ))}
      {hasValue && !known && <option value={value}>{value}</option>}
    </select>
  );
}

function RoleRow({
  role,
  agents,
  skills,
  expanded,
  onToggle,
  onSave,
  onDelete,
  onDuplicate,
}: {
  role: Role;
  agents: AvailableAgent[];
  skills: Skill[];
  expanded: boolean;
  onToggle: () => void;
  onSave: (input: RoleInput) => Promise<void>;
  onDelete: (roleId: string) => Promise<void>;
  onDuplicate: () => void;
}): React.JSX.Element {
  const isDraft = role.id === DRAFT_ROLE_ID;
  const shownHarnesses = Array.from(new Set(role.candidates.map((candidate) => candidate.harnessId)));
  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex w-full items-center gap-2 px-3.5 py-3 text-left outline-none transition-colors hover:bg-muted focus-visible:bg-muted"
      >
        <Icon icon={expanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate type-caption font-medium text-foreground">{role.name}</span>
            {role.builtIn && (
              <span className="rounded-pill bg-muted px-1.5 py-0.5 type-hint normal-case tracking-normal text-muted-foreground">
                Built-in
              </span>
            )}
          </span>
          {role.summary && (
            <span className="mt-0.5 block truncate type-hint normal-case tracking-normal text-muted-foreground">
              {role.summary}
            </span>
          )}
        </span>
        {/* The ordered agents as icons, not names. The order is the fallback
            order, so the icons sit left-to-right in the route's own order. */}
        {shownHarnesses.length > 0 && (
          <span className="flex shrink-0 items-center gap-1 rounded-sm bg-muted/60 px-1.5 py-1">
            {shownHarnesses.slice(0, 4).map((harnessId) => (
              <HarnessIcon key={harnessId} harnessId={harnessId} label="" size="sm" />
            ))}
            {shownHarnesses.length > 4 && (
              <span className="type-hint text-muted-foreground">+{shownHarnesses.length - 4}</span>
            )}
          </span>
        )}
      </button>
      {expanded &&
        (role.builtIn ? (
          <RoleView role={role} agents={agents} onDuplicate={onDuplicate} />
        ) : (
          <RoleEditor role={role} agents={agents} skills={skills} isDraft={isDraft} onSave={onSave} onDelete={onDelete} />
        ))}
    </div>
  );
}

/** A built-in worker role, shown read-only. Built-ins are product defaults, so
 *  they are not editable; "Duplicate" starts an editable copy instead. */
function RoleView({
  role,
  agents,
  onDuplicate,
}: {
  role: Role;
  agents: AvailableAgent[];
  onDuplicate: () => void;
}): React.JSX.Element {
  const nameOf = (harnessId: string): string =>
    agents.find((agent) => agent.harnessId === harnessId)?.displayName ?? harnessId;
  return (
    <div className="border-t border-border bg-card/40 px-3.5 py-3">
      <div className="grid gap-3">
        {role.summary && <p className="type-caption text-foreground">{role.summary}</p>}
        <div className="flex flex-wrap gap-1.5">
          <span className="rounded-pill bg-muted px-2 py-0.5 type-hint normal-case tracking-normal text-muted-foreground">
            {role.mutationCapability === 'mutating' ? 'Changes files' : 'Reads and reviews'}
          </span>
          {role.plannerCapability && (
            <span className="rounded-pill bg-muted px-2 py-0.5 type-hint normal-case tracking-normal text-muted-foreground">
              Plans first
            </span>
          )}
        </div>
        <div className="grid gap-1.5">
          <span className="type-hint normal-case tracking-normal text-muted-foreground">Coding agents, in order</span>
          {role.candidates.map((candidate, index) => (
            <div key={index} className="flex items-center gap-1.5">
              <span className="w-4 shrink-0 text-center type-hint text-muted-foreground">{index + 1}</span>
              <HarnessIcon harnessId={candidate.harnessId} label="" size="sm" />
              <span className="type-caption text-foreground">{nameOf(candidate.harnessId)}</span>
            </div>
          ))}
        </div>
        {role.instructions && (
          <p className="whitespace-pre-wrap rounded-sm bg-muted/50 px-2.5 py-2 type-hint normal-case tracking-normal text-muted-foreground">
            {role.instructions}
          </p>
        )}
        <div className="flex justify-end">
          <SettingsButton label="Duplicate as worker role" variant="secondary" onClick={onDuplicate} />
        </div>
      </div>
    </div>
  );
}

function RoleEditor({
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
        <label className="grid gap-1">
          <span className="type-hint normal-case tracking-normal text-muted-foreground">Name</span>
          <SettingsInput id={`role-name-${role.id}`} value={name} onChange={setName} />
        </label>
        <label className="grid gap-1">
          <span className="type-hint normal-case tracking-normal text-muted-foreground">Summary</span>
          <SettingsInput id={`role-summary-${role.id}`} value={summary} onChange={setSummary} />
        </label>

        {/* The worker's intent. Whether it changes files depends on what it is
            for, so it reads as intent, not a raw capability. Native still
            enforces the choice: a file-changing worker takes the write-lease. */}
        <div className="grid gap-2">
          <span className="type-hint normal-case tracking-normal text-muted-foreground">Rules</span>
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0">
              <span className="block type-caption text-foreground">What this worker does</span>
              <span className="block type-hint normal-case tracking-normal text-muted-foreground">A reader runs alongside others; a file-changer takes the worktree lock.</span>
            </span>
            <SettingsSegmented
              ariaLabel="What this worker does"
              value={mutates ? 'write' : 'read'}
              options={INTENT_OPTIONS}
              onChange={(value) => setMutates(value === 'write')}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0">
              <span className="block type-caption text-foreground">Plans before others act</span>
              <span className="block type-hint normal-case tracking-normal text-muted-foreground">A planner drafts the approach that file-changing work waits on.</span>
            </span>
            <SettingsSegmented
              ariaLabel="Plans before others act"
              value={planner ? 'on' : 'off'}
              options={ON_OFF}
              onChange={(value) => setPlanner(value === 'on')}
            />
          </div>
        </div>

        <div className="grid gap-1.5">
          <span className="type-hint normal-case tracking-normal text-muted-foreground">Coding agents, in order</span>
          {candidates.length === 0 && (
            <p className="type-hint normal-case tracking-normal text-muted-foreground">
              Add a coding agent so this role can be delegated.
            </p>
          )}
          {candidates.map((candidate, index) => (
            <div key={index} className="flex items-center gap-1.5">
              <span className="w-4 shrink-0 text-center type-hint text-muted-foreground">{index + 1}</span>
              <HarnessIcon harnessId={candidate.harnessId} label="" size="sm" />
              <select
                aria-label={`Coding agent ${index + 1}`}
                value={candidate.harnessId}
                onChange={(event) => setCandidate(index, { harnessId: event.target.value })}
                className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-card px-2 type-caption text-foreground outline-none focus:border-border-strong"
              >
                {agents.length === 0 && <option value={candidate.harnessId}>{candidate.harnessId}</option>}
                {agents.map((agent) => (
                  <option key={agent.harnessId} value={agent.harnessId}>{agent.displayName}</option>
                ))}
              </select>
              <ModelSelect
                harnessId={candidate.harnessId}
                value={candidate.modelId ?? null}
                index={index}
                onChange={(modelId) => setCandidate(index, { modelId })}
              />
              <button type="button" aria-label={`Move agent ${index + 1} up`} onClick={() => move(index, -1)} disabled={index === 0} className="flex h-7 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted disabled:opacity-40">↑</button>
              <button type="button" aria-label={`Move agent ${index + 1} down`} onClick={() => move(index, 1)} disabled={index === candidates.length - 1} className="flex h-7 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted disabled:opacity-40">↓</button>
              <button type="button" aria-label={`Remove agent ${index + 1}`} onClick={() => removeCandidate(index)} className="flex h-7 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted">✕</button>
            </div>
          ))}
          <div><SettingsButton label="Add coding agent" variant="secondary" onClick={addCandidate} /></div>
        </div>

        <label className="grid gap-1">
          <span className="type-hint normal-case tracking-normal text-muted-foreground">Skill (optional)</span>
          <select
            aria-label="Referenced skill"
            value={skillId ?? ''}
            onChange={(event) => setSkillId(event.target.value || null)}
            className="h-7 w-full rounded-sm border border-border bg-card px-2 type-caption text-foreground outline-none focus:border-border-strong"
          >
            <option value="">None</option>
            {skills.map((skill) => (
              <option key={skill.id} value={skill.id}>{skill.name}</option>
            ))}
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

function groupStatus(status: SkillInstallation[]): Map<string, SkillInstallation[]> {
  const map = new Map<string, SkillInstallation[]>();
  for (const entry of status) {
    const list = map.get(entry.skillName) ?? [];
    list.push(entry);
    map.set(entry.skillName, list);
  }
  return map;
}

function destinationLabel(destination: string): string {
  switch (destination) {
    case 'claude':
      return 'Claude';
    case 'agents':
      return 'compatible agents';
    default:
      return destination;
  }
}

function firstLine(body: string): string {
  const line = body.split('\n').find((candidate) => candidate.trim().length > 0)?.trim() ?? '';
  return line.length > 96 ? `${line.slice(0, 95)}…` : line || 'Empty skill';
}

function sortRoles(a: Role, b: Role): number {
  if (a.builtIn !== b.builtIn) return a.builtIn ? -1 : 1;
  return a.name.localeCompare(b.name);
}

function messageOf(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = String((error as { message: unknown }).message);
    if (message) return message;
  }
  return fallback;
}
