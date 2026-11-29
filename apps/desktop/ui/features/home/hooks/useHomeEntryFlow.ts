import { useCallback, useEffect, useRef } from 'react';

import { composeRequestText } from '../model/request-text.js';
import { planningModePrompt } from '../model/planning-mode-prompt.js';
import type { TaskComposerHomeEntry } from '../../tasks/components/TaskComposer.js';
import type { TerminalPromptAgent } from '../../terminal/public.js';
import type { HomeWorkMode } from '../../conversations/composer/model/contracts.js';
import type { ComposerSwarmChoice, ComposerWorkspaceDraft } from '../../conversations/public.js';
import {
  LOCAL_HOST_ID,
  extractHostIdFromId,
  isRemoteHostId,
} from '../../../entities/ssh-host/public.js';
import {
  filterRepositoriesByHost,
  resolveSelectedRepositoryForHost,
  setSharedHomeHostId,
  useSharedHomeHostId,
} from '../model/home-host-selection.js';

export interface HomeAgentSelection {
  harnessId: string | null;
  modelId: string | null;
}

export interface HomeLoopDraft {
  goal: string;
  projectId: string;
  notice?: string;
}

export interface UseHomeEntryFlowOptions {
  repositories: readonly { id: string; name: string; path?: string }[];
  selectedRepositoryId: string | null;
  selectedHostId?: string;
  availableHarnessIds?: readonly string[];
  onHostChange?: (hostId: string) => void;
  selectedBotId: string | null;
  focusRequest: number;
  homeAgent: HomeAgentSelection;
  homeTerminalAgent: TerminalPromptAgent | null;
  homeWorkMode: HomeWorkMode;
  terminalAgents: readonly TerminalPromptAgent[];
  setHomeAgent: (update: (current: HomeAgentSelection) => HomeAgentSelection) => void;
  setHomeRepositoryId: (repositoryId: string | null) => void;
  setHomeTerminalAgent: (update: (current: TerminalPromptAgent | null) => TerminalPromptAgent | null) => void;
  setHomeWorkMode: (workMode: HomeWorkMode) => void;
  onStartTerminalAgentFlow: (repositoryId: string, agent: TerminalPromptAgent, prompt: string) => void | Promise<boolean>;
  onStartLoop: (draft: HomeLoopDraft) => void;
  /** Opens the bot and sends the prompt there, so the bot keeps its own agent and model. */
  onStartBotFlow: (botId: string, draft: ComposerWorkspaceDraft) => Promise<boolean>;
  onStartFreeFlow: (
    repositoryId: string,
    prompt: string,
    agent: { harnessId: string; modelId: string | null } | null,
    pastedText: Parameters<TaskComposerHomeEntry['onCapture']>[2],
    displayText: string,
    planningIntent?: string,
    swarm?: ComposerSwarmChoice,
  ) => void | Promise<boolean>;
}
export type HomeEntryFlowResult = TaskComposerHomeEntry;

/**
 * Owns Home's composer choices while the Console retains the actions that
 * create worktrees, terminals, normal agent conversations, and Loop routes.
 */
export function useHomeEntryFlow({
  repositories,
  selectedRepositoryId: selectedRepositoryIdInput,
  selectedBotId,
  selectedHostId: selectedHostIdProp,
  availableHarnessIds,
  onHostChange: _onHostChange,
  focusRequest,
  homeAgent,
  homeTerminalAgent,
  homeWorkMode,
  terminalAgents,
  setHomeAgent,
  setHomeRepositoryId,
  setHomeTerminalAgent,
  setHomeWorkMode,
  onStartTerminalAgentFlow,
  onStartLoop,
  onStartBotFlow,
  onStartFreeFlow,
}: UseHomeEntryFlowOptions): TaskComposerHomeEntry {
  const sharedHostId = useSharedHomeHostId();
  const selectedHostId = selectedHostIdProp ?? sharedHostId;
  const hostRepositories = filterRepositoriesByHost(repositories, selectedHostId);
  const options = hostRepositories.map((repository) => ({ id: repository.id, name: repository.name }));
  const selectedRepositoryId = resolveSelectedRepositoryForHost(
    selectedRepositoryIdInput,
    repositories,
    selectedHostId,
  );
  const prevHostRef = useRef(selectedHostId);

  useEffect(() => {
    if (selectedRepositoryIdInput !== null && selectedRepositoryId === null) {
      setHomeRepositoryId(null);
    }
  }, [selectedRepositoryId, selectedRepositoryIdInput, setHomeRepositoryId]);

  useEffect(() => {
    const hostChanged = prevHostRef.current !== selectedHostId;
    prevHostRef.current = selectedHostId;
    if (homeTerminalAgent && !terminalAgents.some((item) => item.id === homeTerminalAgent.id)) {
      setHomeTerminalAgent(() => null);
    }
    if (
      homeAgent.harnessId
      && availableHarnessIds
      && availableHarnessIds.length > 0
      && !availableHarnessIds.includes(homeAgent.harnessId)
    ) {
      setHomeAgent(() => ({ harnessId: null, modelId: null }));
    } else if (hostChanged && homeAgent.modelId && isRemoteHostId(selectedHostId)) {
      setHomeAgent((current) => (current.modelId ? { ...current, modelId: null } : current));
    }
  }, [availableHarnessIds, homeAgent.harnessId, homeAgent.modelId, homeTerminalAgent, selectedHostId, setHomeAgent, setHomeTerminalAgent, terminalAgents]);
  const onAgentChange = useCallback<TaskComposerHomeEntry['onAgentChange']>((harnessId, modelId) => {
    setHomeAgent((current) => current.harnessId === harnessId && current.modelId === modelId
      ? current
      : { harnessId, modelId });
  }, [setHomeAgent]);
  const onTerminalAgentChange = useCallback<TaskComposerHomeEntry['onTerminalAgentChange']>((agent) => {
    setHomeTerminalAgent((current) => current?.id === (agent?.id ?? null) ? current : agent);
    // Choosing a Terminal agent is choosing how to work: it runs the outcome in
    // a terminal, so the mode on screen says Free flow rather than Plan.
    if (agent) setHomeWorkMode('free-flow');
  }, [setHomeTerminalAgent, setHomeWorkMode]);
  const onChange = useCallback<TaskComposerHomeEntry['onChange']>((repositoryId) => {
    // Choosing a Terminal agent has already answered how this work happens,
    // so choosing where it happens must not overwrite that answer with Plan
    // and silently drop the agent.
    if (repositoryId) {
      const repoHost = extractHostIdFromId(repositoryId);
      if (selectedHostIdProp === undefined && repoHost !== selectedHostId) {
        setSharedHomeHostId(repoHost);
      }
    }
    if (repositoryId !== selectedRepositoryId && !homeTerminalAgent) setHomeWorkMode('plan');
    setHomeRepositoryId(repositoryId);
  }, [homeTerminalAgent, selectedHostId, selectedHostIdProp, selectedRepositoryId, setHomeRepositoryId, setHomeWorkMode]);
  const onCapture = useCallback<TaskComposerHomeEntry['onCapture']>((
    text,
    workMode,
    pastedText,
    displayText,
    swarm,
  ) => {
    if (!selectedRepositoryId) return false;
    // A Terminal agent is its own way of working: it takes the outcome as
    // its first message in a terminal, with no plan and no conversation.
    if (homeTerminalAgent) {
      return onStartTerminalAgentFlow(selectedRepositoryId, homeTerminalAgent, text);
    }
    if (workMode === 'loop') {
      // Loop mode starts nothing: it carries the request into the Loop
      // form, where a person names it and decides when it should run.
      //
      // A Loop has no conversation and no attachment store, so pasted text
      // has nowhere else to go: it belongs in the goal, which is the
      // whole of what every Run is asked to do. Dropping it - which is what
      // happened before - lost part of what the person wrote.
      const composed = composeRequestText(text, pastedText);
      onStartLoop({
        goal: composed.text,
        projectId: selectedRepositoryId,
        notice: composed.droppedPastedText
          ? 'The pasted text was too long to include in a Loop goal, so only what you typed was carried over.'
          : undefined,
      });
      return;
    }
    if (workMode === 'plan') {
      const composed = composeRequestText(text, pastedText);
      return onStartFreeFlow(
        selectedRepositoryId,
        planningModePrompt(composed.text),
        homeAgent.harnessId ? { harnessId: homeAgent.harnessId, modelId: homeAgent.modelId } : null,
        pastedText,
        displayText,
        composed.text,
      );
    }
    if (swarm) return onStartFreeFlow(
      selectedRepositoryId,
      text,
      homeAgent.harnessId ? { harnessId: homeAgent.harnessId, modelId: homeAgent.modelId } : null,
      pastedText,
      displayText,
      undefined,
      swarm,
    );
    return onStartFreeFlow(
      selectedRepositoryId,
      text,
      homeAgent.harnessId ? { harnessId: homeAgent.harnessId, modelId: homeAgent.modelId } : null,
      pastedText,
      displayText,
    );
  }, [
    homeAgent,
    homeTerminalAgent,
    onStartFreeFlow,
    onStartLoop,
    onStartTerminalAgentFlow,
    selectedRepositoryId,
  ]);

  return {
    options,
    selectedRepositoryId,
    selectedBotId: selectedRepositoryId || selectedHostId !== LOCAL_HOST_ID ? null : selectedBotId,
    focusRequest,
    agent: homeAgent,
    onChange,
    onCapture,
    onCaptureBot: !selectedRepositoryId && selectedHostId === LOCAL_HOST_ID && selectedBotId
      ? (draft) => onStartBotFlow(selectedBotId, draft)
      : undefined,
    workMode: homeWorkMode,
    onWorkModeChange: setHomeWorkMode,
    onAgentChange,
    terminalAgents,
    onTerminalAgentChange,
  };
}
