import { useCallback, useEffect, useMemo, useRef } from 'react';

import { useReadyHarnesses } from '../../../../features/agents/public.js';
import { launchableTerminalAgents, useTerminalAgentCatalog, type TerminalPromptAgent } from '../../../../features/terminal/public.js';
import { rememberHarnessModels, rememberedHarnessModels } from '../../../../features/conversations/harness-catalog-public.js';
import { currentModelEffort } from '../../../../features/conversations/model-effort-public.js';
import { projectOptions, useVoiceAdmission, useVoiceDestination } from '../../../../features/voice/public.js';
import type { AgentChoice } from '../../../../features/voice/public.js';
import type { SessionTargetRequest } from '../../../../features/conversations/session-target-public.js';
import { getHarnessModels, getRepositoryHarnessModels } from '../../../../platform/tauri/harness/catalog.js';
import { voiceProjectAgentGet } from '../../../../platform/tauri/voice-project-agent.js';
import { recordRepositoryUserNavigation } from '../../../../platform/tauri/projects/navigation.js';
import type { useConsoleConversationCore } from './useConsoleConversationCore.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

interface SessionReady {
  binding: { sessionId: string; harnessId?: string; modelId?: string | null };
}
type Send<Ready> = (
  text: string, pasted: readonly { text: string }[], display: string, ready: Ready, effort?: string | null,
) => Promise<void>;

interface Input<Ready extends SessionReady> {
  terminalDelivery?: (agent: TerminalPromptAgent, text: string, threadId?: string | null, submit?: boolean, options?: { confirmLaunch?: boolean; background?: boolean }) => Promise<void>;
  conversation: ReturnType<typeof useConsoleConversationCore>;
  /** The project chat runtime: the same functions the composer sends with. */
  project: {
    ensure: (request: SessionTargetRequest) => Promise<Ready>;
    /** A new chat in another project's worktree, added to the tabs without opening it. */
    startInThread: (threadId: string, harnessId: string, modelId: string | null) => Promise<Ready>;
    submit: Send<Ready>;
  };
  root: ReturnType<typeof useConsoleRootState>;
  /** The Task runtime: the same functions the Task composer sends with. */
  tasks: {
    ensure: (scopeId: string | null, request: SessionTargetRequest, reuseOpen: boolean) => Promise<Ready>;
    submit: Send<Ready>;
  };
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}

/**
 * Connects spoken work to the Console's existing chat and terminal delivery paths. Terminal launch
 * acceptance is acknowledged separately from managed chat turn completion.
 */
export function useConsoleVoiceDestination<Ready extends SessionReady>({
  conversation, project, root, tasks, workspace, terminalDelivery,
}: Input<Ready>) {
  const account = useRef({ id: root.currentUser?.id ?? null, active: true });
  if (account.current.id !== (root.currentUser?.id ?? null)) account.current = { id: root.currentUser?.id ?? null, active: true };
  useEffect(() => {
    const owner = account.current; owner.active = true;
    return () => { owner.active = false; };
  }, [root.currentUser?.id]);
  const owner = conversation.composerOwnerTab?.kind === 'chat' ? conversation.composerOwnerTab : null;
  const projectOpen = root.routeState.isLive && workspace.activeThread !== null && workspace.activeRepository !== null
    && root.taskRuntimeState.activeTaskConversationId === null;
  const open = useMemo(() => projectOpen && workspace.activeRepository
    ? { repositoryId: workspace.activeRepository.id, repositoryName: workspace.activeRepository.name, hasChat: owner !== null }
    : null, [projectOpen, workspace.activeRepository?.id, workspace.activeRepository?.name, owner !== null]);
  const projects = useMemo(
    () => projectOptions(root.workspace.repositories, root.workspace.threads),
    [root.workspace.repositories, root.workspace.threads],
  );
  const state = useVoiceDestination(open, projects);
  const { items } = useReadyHarnesses();
  const { items: terminalItems } = useTerminalAgentCatalog();
  const terminalInventory = useRef(terminalItems);
  terminalInventory.current = terminalItems;
  const inventory = useRef(items);
  inventory.current = items;
  const modelsFor = useCallback((harnessId: string) => {
    const remembered = rememberedHarnessModels(harnessId);
    return remembered.length > 0 ? remembered : inventory.current.find(item => item.harnessId === harnessId)?.models ?? [];
  }, []);
  // A prepared binding already passed admission. Its known catalog supplies the same effort as the
  // pill even while inventory refreshes; the catalog itself never authorizes starting another agent.
  const effortFor = (ready: SessionReady): string | null => {
    const { harnessId, modelId } = ready.binding;
    if (!harnessId) return null;
    const models = modelsFor(harnessId);
    return currentModelEffort(modelId ? models.find(model => model.id === modelId) : models.find(model => model.isDefault) ?? models[0]);
  };
  const withEffort = (send: Send<Ready>): Send<Ready> => (text, pasted, display, ready) => send(text, pasted, display, ready, effortFor(ready));
  const sendProject = withEffort(project.submit);
  const sendTask = withEffort(tasks.submit);

  const taskBinding = conversation.activeTaskSnapshot?.binding ?? conversation.activeTaskReady?.binding;
  const taskOpen = root.taskRuntimeState.activeTaskConversationId !== null && root.routeState.isLive
    && conversation.activeTaskSnapshot?.readOnly !== true;
  const taskModel = conversation.activeTaskSnapshot?.binding.selectedModelId ?? conversation.activeTaskReady?.binding.modelId ?? null;
  const homeDraftAgent = root.homeDraft.homeAgent;
  const homeAgent = useMemo(
    () => homeDraftAgent.harnessId ? { harnessId: homeDraftAgent.harnessId, modelId: homeDraftAgent.modelId } : null,
    [homeDraftAgent.harnessId, homeDraftAgent.modelId],
  );
  const openTaskId = root.taskRuntimeState.activeTaskConversationId;
  const openTaskAgent = useMemo(
    () => taskOpen && taskBinding && openTaskId ? { harnessId: taskBinding.harnessId, modelId: taskModel } : null,
    [taskOpen, taskBinding?.harnessId, taskModel, openTaskId],
  );
  useEffect(() => {
    if (!openTaskAgent || rememberedHarnessModels(openTaskAgent.harnessId).length > 0) return;
    const listed = items.find(item => item.harnessId === openTaskAgent.harnessId)?.models;
    if (listed?.length) rememberHarnessModels(openTaskAgent.harnessId, listed);
  }, [items, openTaskAgent]);

  const admittedAccount = account.current;
  const admit = useVoiceAdmission({
    destination: state.destination,
    terminal: {
      choice: state.agentPick,
      agents: () => launchableTerminalAgents(terminalInventory.current).map(agent => ({
        id: agent.id, name: agent.displayName, icon: agent.icon, acceptsLaunchPrompt: agent.acceptsLaunchPrompt,
      })),
      threadId: (repositoryId) => repositoryId === workspace.activeRepository?.id && workspace.activeThread
        ? workspace.activeThread.id : projects.find(item => item.repositoryId === repositoryId)?.threadId ?? null,
      deliver: async (agent, text, threadId) => {
        if (!terminalDelivery || state.destination.kind !== 'project') throw new Error('This project is no longer open.');
        const repositoryId = state.destination.repositoryId;
        const checkAccount = (): void => {
          if (!admittedAccount.id || !admittedAccount.active || account.current !== admittedAccount) throw new Error('This project is no longer open.');
        };
        checkAccount();
        await recordRepositoryUserNavigation(repositoryId, threadId);
        checkAccount();
        await terminalDelivery(agent, text, threadId, true, { confirmLaunch: true, background: true });
      },
    },
    tasks: {
      scopeId: root.taskRuntimeState.taskState.scopeId,
      openTask: openTaskAgent && openTaskId ? { conversationId: openTaskId, agent: openTaskAgent } : null,
      homeAgent,
      pick: state.agentPick,
      ensure: tasks.ensure,
      submit: sendTask,
    },
    project: open && workspace.activeRepository
      ? {
        repositoryId: workspace.activeRepository.id,
        openChat: owner
          ? {
            conversationId: owner.sessionId ?? null,
            agent: owner.harnessId ? { harnessId: owner.harnessId, modelId: owner.selectedModelId ?? null } : null,
          }
          : null,
        pick: state.agentPick,
        loadSaved: async () => {
          const saved = await voiceProjectAgentGet(workspace.activeRepository?.id ?? '');
          return saved ? { harnessId: saved.harnessId, modelId: saved.modelId } : null;
        },
        ensure: project.ensure,
        submit: sendProject,
      }
      : null,
    other: projects.length > 0
      ? {
        projects,
        pick: state.agentPick,
        loadSaved: async (repositoryId) => {
          const saved = await voiceProjectAgentGet(repositoryId);
          return saved ? { harnessId: saved.harnessId, modelId: saved.modelId } : null;
        },
        start: (threadId, agent) => project.startInThread(threadId, agent.harnessId, agent.modelId),
        submit: sendProject,
      }
      : null,
  });
  // An explicit choice applies to the next request. Admission starts a new Task only when its agent
  // or model differs, so work already in flight keeps its original binding.
  const pickAgent = useCallback((agent: AgentChoice): void => {
    if (state.destination.kind === 'project' || agent.kind === 'terminal') {
      state.chooseAgent(agent, state.destination.kind === 'project' ? state.destination.repositoryId : 'tasks');
    } else {
      const catalog = modelsFor(agent.harnessId);
      const defaultId = (catalog.find(model => model.isDefault) ?? catalog[0])?.id;
      // Preserve an existing implicit default when either clicked or spoken selection names it.
      const choice = openTaskAgent?.harnessId === agent.harnessId && openTaskAgent.modelId === null && agent.modelId === defaultId
        ? { ...agent, modelId: null } : agent;
      state.chooseAgent(choice, 'tasks');
      root.homeDraft.setHomeAgent({ harnessId: choice.harnessId, modelId: choice.modelId });
    }
  }, [state.destination, state.chooseAgent, openTaskAgent, modelsFor, root.homeDraft.setHomeAgent]);
  // Read an agent's model catalog the way the Composer does: Tasks in the Tasks scope, else in the open project.
  const taskScopeId = root.taskRuntimeState.taskState.scopeId;
  const projectId = workspace.activeRepository?.id ?? null;
  const loadModels = useCallback(async (harnessId: string) => {
    if (taskScopeId) return (await getHarnessModels(taskScopeId, harnessId)).models;
    if (projectId) return (await getRepositoryHarnessModels(projectId, harnessId)).models;
    throw new Error('No place to read models from yet.');
  }, [taskScopeId, projectId]);
  const openChatAgent = owner?.harnessId ? { harnessId: owner.harnessId, modelId: owner.selectedModelId ?? null } : null;
  const tasksAgent = useMemo(() => ({ openTask: openTaskAgent, home: homeAgent }), [openTaskAgent, homeAgent]);
  return { admit, pickAgent, loadModels, ...state, open, openChatAgent, projects, tasksAgent };
}
