import { useCallback, useEffect, useMemo, useRef } from 'react';

import { useReadyHarnesses } from '../../../../features/agents/public.js';
import { launchableSelectorTerminals, useTerminalAgentCatalog, type TerminalPromptAgent } from '../../../../features/terminal/public.js';
import { rememberHarnessModels, rememberedHarnessModels } from '../../../../features/conversations/harness-catalog-public.js';
import { currentModelEffort } from '../../../../features/conversations/model-effort-public.js';
import { useOnboardingActive, useVoiceUnlocked } from '../../../../features/onboarding/public.js';
import {
  isLiveVoiceState,
  ensureCatalog,
  projectOptions,
  resolveDefaultPersonalBotId,
  useVoiceAdmission,
  useVoiceDestination,
  useWakeVoiceStart,
  type AgentChoice,
} from '../../../../features/voice/public.js';
import type { SessionTargetRequest } from '../../../../features/conversations/session-target-public.js';
import { getHarnessModelsUnscoped, getRepositoryHarnessModels } from '../../../../platform/tauri/harness/catalog.js';
import { voiceProjectAgentGet } from '../../../../platform/tauri/voice-project-agent.js';
import { recordRepositoryUserNavigation } from '../../../../platform/tauri/projects/navigation.js';
import { useConsolePersonalVoice } from './useConsolePersonalVoice.js';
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
    ensure: (request: SessionTargetRequest, reuseOpen: boolean) => Promise<Ready>;
    ensureVoice?: (request: SessionTargetRequest, deliveryId: string) => Promise<Ready>;
    submit: Send<Ready>;
    changeEngine?: (conversationId: string, selection: AgentChoice) => Promise<void>;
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
  const owner = conversation.voiceOwnerTab?.kind === 'chat' ? conversation.voiceOwnerTab : null;
  // A chat in its own window keeps its project open for Voice even when this window shows something else.
  const windowKey = conversation.voiceOwnerWindowKey;
  const projectOpen = workspace.activeRepository !== null && (windowKey !== null
    || (root.routeState.isLive && workspace.activeThread !== null && root.taskRuntimeState.activeTaskConversationId === null));
  const open = useMemo(() => projectOpen && workspace.activeRepository
    ? { repositoryId: workspace.activeRepository.id, repositoryName: workspace.activeRepository.name, hasChat: owner !== null }
    : null, [projectOpen, workspace.activeRepository?.id, workspace.activeRepository?.name, owner !== null]);
  const projects = useMemo(
    () => projectOptions(root.workspace.repositories, root.workspace.threads),
    [root.workspace.repositories, root.workspace.threads],
  );
  const accountId = root.currentUser?.id ?? null;
  const callLive = isLiveVoiceState(root.voice?.status?.sessionState ?? 'idle');
  const latestBotId = resolveDefaultPersonalBotId(accountId, root.taskRuntimeState.taskState?.tasks ?? []);
  const callBotRef = useRef<{ accountId: string | null; live: boolean; botId: string | null }>({
    accountId, live: callLive, botId: latestBotId,
  });
  if (callBotRef.current.accountId !== accountId || !callLive || (callBotRef.current.botId === null && latestBotId !== null)) {
    callBotRef.current = { accountId, live: callLive, botId: latestBotId };
  }
  const state = useVoiceDestination(open, projects, accountId, callLive ? callBotRef.current.botId : latestBotId);
  const onboarding = useOnboardingActive();
  const voiceUnlocked = typeof useVoiceUnlocked === 'function' ? useVoiceUnlocked() : false;
  useWakeVoiceStart({
    callLive,
    enabled: voiceUnlocked && !onboarding && Boolean(root.currentUser),
    latestBotId,
    currentDestination: state.destination,
    chooseDestination: state.chooseDestination,
  });
  // Working in a chat's own window is an explicit choice of that chat: Voice starts there, with the
  // chat's agent and model. Never mid-call, which must keep going where it was aimed.
  const repositoryId = workspace.activeRepository?.id ?? null;
  const repositoryName = workspace.activeRepository?.name ?? '';
  const callLiveNow = useRef(callLive);
  callLiveNow.current = callLive;
  useEffect(() => {
    if (windowKey && repositoryId && !callLiveNow.current) state.chooseDestination({ kind: 'project', repositoryId, repositoryName });
    // Chosen once per focus of a window, not whenever the selection object changes.
  }, [windowKey]);
  const { items } = useReadyHarnesses();
  const { items: terminalItems, managed: managedTerminals } = useTerminalAgentCatalog();
  const terminalInventory = useRef({ items: terminalItems, managed: managedTerminals });
  terminalInventory.current = { items: terminalItems, managed: managedTerminals };
  const inventory = useRef(items);
  inventory.current = items;
  const browsedHarness = conversation.activeTaskSnapshot?.binding.harnessId ?? conversation.activeTaskReady?.binding.harnessId;
  useEffect(() => {
    if (!browsedHarness || rememberedHarnessModels(browsedHarness).length > 0) return;
    const listed = items.find(item => item.harnessId === browsedHarness)?.models;
    if (listed?.length) rememberHarnessModels(browsedHarness, listed);
  }, [items, browsedHarness]);
  const modelsFor = useCallback((harnessId: string) => {
    const remembered = rememberedHarnessModels(harnessId);
    return remembered.length > 0 ? remembered : inventory.current.find(item => item.harnessId === harnessId)?.models ?? [];
  }, []);
  // Read an agent's model catalog the way the Composer does: in the open project, else with no place chosen.
  const projectId = workspace.activeRepository?.id ?? null;
  const loadModels = useCallback(async (harnessId: string) => {
    if (projectId) return (await getRepositoryHarnessModels(projectId, harnessId)).models;
    return (await getHarnessModelsUnscoped(harnessId)).models;
  }, [projectId]);
  // A prepared binding already passed admission. Ensure its catalog is known before reading effort so
  // chosen or default reasoning effort is never dropped when the first request beats pill discovery.
  const effortFor = (ready: SessionReady): string | null => {
    const { harnessId, modelId } = ready.binding;
    if (!harnessId) return null;
    const models = modelsFor(harnessId);
    return currentModelEffort(modelId ? models.find(model => model.id === modelId) : models.find(model => model.isDefault) ?? models[0]);
  };
  const withEffort = (send: Send<Ready>): Send<Ready> => async (text, pasted, display, ready) => {
    const { harnessId } = ready.binding;
    if (harnessId && modelsFor(harnessId).length === 0) {
      const item = inventory.current.find(entry => entry.harnessId === harnessId);
      if (item?.capabilities) await ensureCatalog(item, loadModels);
    }
    return send(text, pasted, display, ready, effortFor(ready));
  };
  const admittedAccount = account.current;
  const isCurrent = (): boolean => Boolean(admittedAccount.id && admittedAccount.active && account.current === admittedAccount);
  const taskVoiceContextRef = useRef<{ accountId: string; conversationId: string; text: string } | null>(null);
  const setTaskVoiceContext = useCallback((next: { accountId: string; conversationId: string; text: string } | null) => {
    taskVoiceContextRef.current = next;
  }, []);
  const sendProject = withEffort(project.submit);
  const sendTaskWithEffort = withEffort(tasks.submit);
  const sendTask: Send<Ready> = async (text, pasted, display, ready) => {
    const ctx = taskVoiceContextRef.current;
    const prompt = ctx && ctx.accountId === admittedAccount.id && ctx.conversationId === ready.binding.sessionId && ctx.text
      ? [ctx.text, '---', text].join('\n\n')
      : text;
    return sendTaskWithEffort(prompt, pasted, display, ready);
  };
  const homeDraftAgent = root.homeDraft.homeAgent;
  const homeAgent = useMemo(
    () => homeDraftAgent.harnessId ? { harnessId: homeDraftAgent.harnessId, modelId: homeDraftAgent.modelId } : null,
    [homeDraftAgent.harnessId, homeDraftAgent.modelId],
  );
  const personal = useConsolePersonalVoice({ accountId: root.currentUser?.id ?? null, isCurrent });
  const admit = useVoiceAdmission({
    isCurrent,
    destination: state.destination,
    terminal: {
      choice: state.agentPick,
      agents: () => launchableSelectorTerminals(terminalInventory.current).map(agent => ({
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
      openTask: null,
      homeAgent,
      pick: state.agentPick,
      ensure: tasks.ensure,
      ...(tasks.ensureVoice ? { ensurePersonal: tasks.ensureVoice } : {}),
      ...personal,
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
  const pickAgent = useCallback((agent: AgentChoice): void | Promise<void> => {
    if (state.destination.kind === 'tasks' && state.destination.conversationId) {
      if (!isCurrent()) return Promise.reject(new Error('This account is no longer active.'));
      if (agent.kind === 'terminal') return Promise.reject(new Error('Choose a coding agent for this bot.'));
      if (!tasks.changeEngine) return Promise.reject(new Error('Agent changes are unavailable right now. Try again.'));
      return tasks.changeEngine(state.destination.conversationId, agent);
    }
    if (state.destination.kind === 'project' || agent.kind === 'terminal') {
      state.chooseAgent(agent, state.destination.kind === 'project' ? state.destination.repositoryId : 'tasks');
    } else {
      state.chooseAgent(agent, 'tasks');
      root.homeDraft.setHomeAgent({ harnessId: agent.harnessId, modelId: agent.modelId });
    }
  }, [state.destination, state.chooseAgent, root.homeDraft.setHomeAgent, tasks.changeEngine, admittedAccount]);
  const openChatAgent = owner?.harnessId ? { harnessId: owner.harnessId, modelId: owner.selectedModelId ?? null } : null;
  const tasksAgent = useMemo(() => ({ openTask: null, home: homeAgent }), [homeAgent]);
  return { admit, pickAgent, loadModels, setTaskVoiceContext, ...state, open, openChatAgent, projects, tasksAgent };
}
