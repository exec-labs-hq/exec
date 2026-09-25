import { useCallback } from 'react';

import { composeGoalObjective } from '../model/goal-objective.js';
import { planningModePrompt } from '../model/planning-mode-prompt.js';
import type { TaskComposerHomeEntry } from '../../tasks/components/TaskComposer.js';
import type { TerminalPromptAgent } from '../../terminal/public.js';
import type { HomeWorkMode } from '../../conversations/composer/model/contracts.js';

export interface HomeAgentSelection {
  harnessId: string | null;
  modelId: string | null;
}

export interface HomeLoopDraft {
  objective: string;
  projectId: string;
  notice?: string;
}

export interface UseHomeEntryFlowOptions {
  repositories: readonly { id: string; name: string }[];
  selectedRepositoryId: string | null;
  focusRequest: number;
  homeAgent: HomeAgentSelection;
  homeTerminalAgent: TerminalPromptAgent | null;
  homeWorkMode: HomeWorkMode;
  terminalAgents: readonly TerminalPromptAgent[];
  setHomeAgent: (update: (current: HomeAgentSelection) => HomeAgentSelection) => void;
  setHomeRepositoryId: (repositoryId: string | null) => void;
  setHomeTerminalAgent: (update: (current: TerminalPromptAgent | null) => TerminalPromptAgent | null) => void;
  setHomeWorkMode: (workMode: HomeWorkMode) => void;
  onStartTerminalAgentFlow: (repositoryId: string, agent: TerminalPromptAgent, prompt: string) => void;
  onStartLoop: (draft: HomeLoopDraft) => void;
  onStartFreeFlow: (
    repositoryId: string,
    prompt: string,
    agent: { harnessId: string; modelId: string | null } | null,
    pastedText: Parameters<TaskComposerHomeEntry['onCapture']>[2],
    displayText: string,
    planningIntent?: string,
  ) => void;
}

/**
 * Owns Home's composer choices while the Console retains the actions that
 * create worktrees, terminals, normal agent conversations, and Loop routes.
 */
export function useHomeEntryFlow({
  repositories,
  selectedRepositoryId: selectedRepositoryIdInput,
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
  onStartFreeFlow,
}: UseHomeEntryFlowOptions): TaskComposerHomeEntry {
  const options = repositories.map((repository) => ({ id: repository.id, name: repository.name }));
  const selectedRepositoryId = options.some((repository) => repository.id === selectedRepositoryIdInput)
    ? selectedRepositoryIdInput
    : null;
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
    if (repositoryId !== selectedRepositoryId && !homeTerminalAgent) setHomeWorkMode('plan');
    setHomeRepositoryId(repositoryId);
  }, [homeTerminalAgent, selectedRepositoryId, setHomeRepositoryId, setHomeWorkMode]);
  const onCapture = useCallback<TaskComposerHomeEntry['onCapture']>((
    text,
    workMode,
    pastedText,
    displayText,
  ) => {
    if (!selectedRepositoryId) return;
    // A Terminal agent is its own way of working: it takes the outcome as
    // its first message in a terminal, with no plan and no conversation.
    if (homeTerminalAgent) {
      void onStartTerminalAgentFlow(selectedRepositoryId, homeTerminalAgent, text);
      return;
    }
    if (workMode === 'loop') {
      // Loop mode starts nothing: it carries the objective into the Loop
      // form, where a person names it and decides when it should run.
      //
      // A Loop has no conversation and no attachment store, so pasted text
      // has nowhere else to go: it belongs in the objective, which is the
      // whole of what every Run is asked to do. Dropping it - which is what
      // happened before - lost part of what the person wrote.
      const composed = composeGoalObjective(text, pastedText);
      onStartLoop({
        objective: composed.objective,
        projectId: selectedRepositoryId,
        notice: composed.droppedPastedText
          ? 'The pasted text was too long to include in a Loop objective, so only what you typed was carried over.'
          : undefined,
      });
      return;
    }
    if (workMode === 'plan') {
      const composed = composeGoalObjective(text, pastedText);
      void onStartFreeFlow(
        selectedRepositoryId,
        planningModePrompt(composed.objective),
        homeAgent.harnessId ? { harnessId: homeAgent.harnessId, modelId: homeAgent.modelId } : null,
        pastedText,
        displayText,
        composed.objective,
      );
      return;
    }
    void onStartFreeFlow(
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
    focusRequest,
    agent: homeAgent,
    onChange,
    onCapture,
    workMode: homeWorkMode,
    onWorkModeChange: setHomeWorkMode,
    onAgentChange,
    terminalAgents,
    onTerminalAgentChange,
  };
}
