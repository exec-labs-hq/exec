import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  startingDestination,
  type AgentChoice,
  type ProjectOption,
  type VoiceDestination,
} from '../model/destination.js';

/** The project that is open, if any, as far as voice needs to know. */
export interface OpenProject {
  repositoryId: string;
  repositoryName: string;
  hasChat: boolean;
}

export interface VoiceDestinationState {
  destination: VoiceDestination;
  /** The project choice, or a terminal choice on Tasks waiting for an explicit project. */
  agentPick: AgentChoice | null;
  chooseDestination: (destination: VoiceDestination) => void;
  /** Scope the choice to `repositoryId`, or to Tasks while a terminal waits for a project. */
  chooseAgent: (agent: AgentChoice | null, repositoryId: string) => void;
}

const NO_PROJECTS: readonly ProjectOption[] = [];

/**
 * Where spoken work goes right now. Tasks unless a project with a chat is open; the person can
 * override either on the call. A pick of an agent belongs to one project, so leaving that project
 * or switching to Tasks forgets it. A terminal selected on Tasks waits for an explicit project.
 */
export function useVoiceDestination(
  open: OpenProject | null,
  projects: readonly ProjectOption[] = NO_PROJECTS,
): VoiceDestinationState {
  const [picked, setPicked] = useState<VoiceDestination | null>(null);
  const [agentPick, setAgentPick] = useState<{ repositoryId: string; choice: AgentChoice } | null>(null);
  const repositoryId = open?.repositoryId;
  const repositoryName = open?.repositoryName;
  const hasChat = open?.hasChat;
  // Keyed on the fields, so a caller that builds `open` inline does not recompute every render.
  const destination = useMemo(
    () => startingDestination(
      repositoryId === undefined ? null : { repositoryId, repositoryName: repositoryName ?? '', hasChat: hasChat === true },
      picked,
      projects,
    ),
    [repositoryId, repositoryName, hasChat, picked, projects],
  );
  const projectId = destination.kind === 'project' ? destination.repositoryId : null;
  const agentScope = projectId ?? 'tasks';

  // Only a pick for some other project is dropped: one made for the project just moved to survives.
  useEffect(() => {
    setAgentPick((current) => {
      if (!current || current.repositoryId === agentScope) return current;
      if (current.repositoryId === 'tasks' && current.choice.kind === 'terminal' && projectId !== null) return { ...current, repositoryId: projectId };
      return null;
    });
  }, [projectId, agentScope]);

  const chooseDestination = useCallback((next: VoiceDestination) => setPicked(next), []);
  const chooseAgent = useCallback(
    (choice: AgentChoice | null, repositoryId: string) => setAgentPick(choice ? { repositoryId, choice } : null),
    [],
  );
  return {
    destination,
    agentPick: agentPick && (agentPick.repositoryId === agentScope
      || (agentPick.repositoryId === 'tasks' && agentPick.choice.kind === 'terminal' && projectId !== null)) ? agentPick.choice : null,
    chooseDestination,
    chooseAgent,
  };
}
