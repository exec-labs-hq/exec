import { useCallback, useEffect, useRef, useState } from 'react';

import { DEFAULT_AGENT_ID } from '../../../agents/public.js';
import {
  orchestrationBuiltinRoles,
  orchestrationDeleteRole,
  orchestrationListRoles,
  orchestrationListSkills,
  orchestrationSaveRole,
  type Role,
  type RoleInput,
  type SkillSummary,
} from '../../../orchestration/public.js';
import { getHarnessInventory } from '../../../../platform/tauri/harness/catalog.js';
import { getTerminalAgentCatalog } from '../../../../platform/tauri/terminal/catalog.js';
import { DRAFT_ROLE_ID, availableWorkerAgents, roleErrorMessage, sortRoles, type AvailableAgent } from './model.js';

function loadFailureMessage(state: {
  rolesUnavailable: boolean;
  routesDegraded: boolean;
  userRolesUnavailable: boolean;
  skillsUnavailable: boolean;
  agentsLoadFailed: boolean;
}): string | null {
  if (state.rolesUnavailable) return "Worker roles couldn't be loaded right now.";
  if (state.routesDegraded) return "Saved worker routes couldn't be loaded. Automatic routes are shown for now.";
  if (state.userRolesUnavailable) return "Saved worker roles couldn't be loaded right now.";
  if (state.skillsUnavailable) return "Saved skills for worker roles couldn't be loaded right now.";
  if (state.agentsLoadFailed) return "Available coding agents couldn't be checked right now.";
  return null;
}

/** Loads, retries, and mutates built-in and custom worker roles with epoch fencing. */
export function useWorkerRolesState(reloadKey = 0) {
  const [roles, setRoles] = useState<Role[]>([]);
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [agents, setAgents] = useState<AvailableAgent[]>([]);
  const [agentsLoaded, setAgentsLoaded] = useState(false);
  const [agentsLoadFailed, setAgentsLoadFailed] = useState(false);
  const [expandedRoleId, setExpandedRoleId] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [rolesUnavailable, setRolesUnavailable] = useState(false);
  const [userRolesUnavailable, setUserRolesUnavailable] = useState(false);
  const [skillsUnavailable, setSkillsUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const mutationEpochRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const retryRoles = useCallback((): void => {
    setError(null);
    setRetryTick((tick) => tick + 1);
  }, []);

  useEffect(() => {
    let live = true;
    const epochAtStart = mutationEpochRef.current;
    void Promise.allSettled([orchestrationBuiltinRoles(), orchestrationListRoles(), orchestrationListSkills()]).then(
      ([builtinRes, userRolesRes, userSkillsRes]) => {
        if (!live || !mountedRef.current) return;
        setRolesUnavailable(builtinRes.status === 'rejected');
        setUserRolesUnavailable(userRolesRes.status === 'rejected');
        setSkillsUnavailable(userSkillsRes.status === 'rejected');
        if (userSkillsRes.status === 'fulfilled') setSkills(userSkillsRes.value);
        if (mutationEpochRef.current !== epochAtStart) return;
        setRoles((current) => {
          const nextBuiltins = builtinRes.status === 'fulfilled' ? builtinRes.value : current.filter((role) => role.builtIn);
          const draft = current.filter((role) => role.id === DRAFT_ROLE_ID);
          const nextCustom = userRolesRes.status === 'fulfilled'
            ? userRolesRes.value
            : current.filter((role) => !role.builtIn && role.id !== DRAFT_ROLE_ID);
          return [...nextBuiltins, ...draft, ...nextCustom].sort(sortRoles);
        });
      },
    );
    return () => { live = false; };
  }, [reloadKey, retryTick]);

  useEffect(() => {
    let live = true;
    void Promise.allSettled([getHarnessInventory(), getTerminalAgentCatalog()]).then(([inventory, terminal]) => {
      if (!live || !mountedRef.current) return;
      const failed = inventory.status === 'rejected' || terminal.status === 'rejected';
      setAgentsLoadFailed(failed);
      if (!failed) {
        setAgents(availableWorkerAgents(inventory.value.items, terminal.value.items));
        setAgentsLoaded(true);
      } else if (inventory.status === 'fulfilled' || terminal.status === 'fulfilled') {
        setAgents(availableWorkerAgents(
          inventory.status === 'fulfilled' ? inventory.value.items : [],
          terminal.status === 'fulfilled' ? terminal.value.items : [],
        ));
      }
    });
    return () => { live = false; };
  }, [reloadKey, retryTick]);

  const saveRole = async (input: RoleInput): Promise<void> => {
    mutationEpochRef.current += 1;
    try {
      const saved = await orchestrationSaveRole(input);
      mutationEpochRef.current += 1;
      if (!mountedRef.current) return;
      setRoles((current) => {
        if (saved.builtIn) return current.map((role) => (role.id === saved.id ? saved : role));
        const without = current.filter((role) => role.id !== saved.id && role.id !== DRAFT_ROLE_ID);
        return [...without, saved].sort(sortRoles);
      });
      setExpandedRoleId(saved.id);
      setError(null);
    } catch (caught) {
      if (mountedRef.current) setError(roleErrorMessage(caught, 'That role could not be saved.'));
    }
  };

  const deleteRole = async (roleId: string): Promise<void> => {
    if (roleId === DRAFT_ROLE_ID) {
      setRoles((current) => current.filter((role) => role.id !== DRAFT_ROLE_ID));
      setExpandedRoleId(null);
      return;
    }
    mutationEpochRef.current += 1;
    try {
      await orchestrationDeleteRole(roleId);
      mutationEpochRef.current += 1;
      if (!mountedRef.current) return;
      setRoles((current) => current.filter((role) => role.id !== roleId));
      setExpandedRoleId(null);
      setError(null);
    } catch (caught) {
      if (mountedRef.current) setError(roleErrorMessage(caught, 'That role could not be removed.'));
    }
  };

  const resetBuiltinRoute = async (roleId: string): Promise<void> => {
    mutationEpochRef.current += 1;
    const epoch = mutationEpochRef.current;
    try {
      await orchestrationDeleteRole(roleId);
      const refreshed = await orchestrationBuiltinRoles();
      mutationEpochRef.current += 1;
      if (!mountedRef.current || mutationEpochRef.current !== epoch + 1) return;
      setRolesUnavailable(false);
      setRoles((current) => [...refreshed, ...current.filter((role) => !role.builtIn)].sort(sortRoles));
      setError(null);
    } catch (caught) {
      if (mountedRef.current) setError(roleErrorMessage(caught, 'That route could not be reset.'));
    }
  };

  const openDraft = (): void => {
    const draft: Role = {
      id: DRAFT_ROLE_ID, builtIn: false, slug: '', name: 'New worker role', summary: '', instructions: '',
      mutationCapability: 'mutating', plannerCapability: false, skillId: null,
      candidates: [{ position: 0, interfaceMode: 'managed', harnessId: DEFAULT_AGENT_ID, modelId: null, modelEffort: null }],
    };
    setRoles((current) => [...current.filter((role) => role.id !== DRAFT_ROLE_ID), draft].sort(sortRoles));
    setExpandedRoleId(DRAFT_ROLE_ID);
  };

  const routesDegraded = roles.some((role) => role.builtIn && role.routeDegraded === true);
  const loadMessage = loadFailureMessage({ rolesUnavailable, routesDegraded, userRolesUnavailable, skillsUnavailable, agentsLoadFailed });

  return {
    roles, skills, agents, agentsLoaded, expandedRoleId, setExpandedRoleId,
    rolesUnavailable, userRolesUnavailable, error, setError, loadMessage,
    retryRoles, saveRole, deleteRole, resetBuiltinRoute, openDraft,
  };
}
