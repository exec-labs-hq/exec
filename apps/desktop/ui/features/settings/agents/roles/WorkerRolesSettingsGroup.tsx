import { useEffect, useState } from 'react';

import { DEFAULT_AGENT_ID } from '../../../agents/public.js';
import { orchestrationBuiltinRoles, orchestrationDeleteRole, orchestrationListRoles, orchestrationListSkills, orchestrationSaveRole, type Role, type RoleInput, type SkillSummary } from '../../../orchestration/public.js';
import { getHarnessInventory } from '../../../../platform/tauri/harness/catalog.js';
import { getTerminalAgentCatalog } from '../../../../platform/tauri/terminal/catalog.js';
import { SettingsButton, SettingsError, SettingsGroup } from '../../primitives/public.js';
import { RoleRow } from './RoleRow.js';
import { DRAFT_ROLE_ID, availableWorkerAgents, roleErrorMessage, sortRoles, type AvailableAgent } from './model.js';

/** Agent Settings group for product-default and your own worker roles. */
export function WorkerRolesSettingsGroup(): React.JSX.Element {
  const [roles, setRoles] = useState<Role[]>([]);
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [agents, setAgents] = useState<AvailableAgent[]>(() => availableWorkerAgents());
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
      const [userRoles, nextSkills] = await Promise.all([orchestrationListRoles(), orchestrationListSkills()]);
      setRoles((builtins) => [...builtins.filter((role) => role.builtIn), ...userRoles].sort(sortRoles));
      setSkills(nextSkills);
    } catch {
      // The built-ins above are still useful when offline.
      setSkills([]);
    }
  };
  useEffect(() => {
    void load();
    Promise.all([getHarnessInventory(), getTerminalAgentCatalog()])
      .then(([inventory, terminalAgents]) => setAgents(availableWorkerAgents(inventory.items, terminalAgents.items)))
      .catch(() => setAgents(availableWorkerAgents()));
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
      setError(roleErrorMessage(caught, 'That role could not be saved.'));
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
      setError(roleErrorMessage(caught, 'That role could not be removed.'));
    }
  };
  const openDraft = (): void => {
    const draft: Role = {
      id: DRAFT_ROLE_ID,
      builtIn: false,
      slug: '',
      name: 'New worker role',
      summary: '',
      instructions: '',
      mutationCapability: 'mutating',
      plannerCapability: false,
      skillId: null,
      candidates: [{ position: 0, interfaceMode: 'managed', harnessId: DEFAULT_AGENT_ID, modelId: null, modelEffort: null }],
    };
    setRoles((current) => [...current.filter((role) => role.id !== DRAFT_ROLE_ID), draft].sort(sortRoles));
    setExpandedRoleId(DRAFT_ROLE_ID);
  };
  return (
    <>
      {error && <SettingsError message={error} />}
      <SettingsGroup title="Worker roles" labelledBy="roles-heading" overflowVisible={true} action={<SettingsButton label="New worker role" variant="quiet" onClick={() => openDraft()} />}>
        {roles.length === 0 ? (
          <div className="px-3.5 py-4"><p className="type-caption font-medium text-foreground">No worker roles yet.</p><p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">Create a worker role to give a delegated worker a job and an ordered list of coding agents.</p></div>
        ) : roles.map((role) => (
          <RoleRow key={role.id} role={role} agents={agents} skills={skills} expanded={expandedRoleId === role.id} onToggle={() => setExpandedRoleId((current) => (current === role.id ? null : role.id))} onSave={saveRole} onDelete={deleteRole} />
        ))}
      </SettingsGroup>
    </>
  );
}
