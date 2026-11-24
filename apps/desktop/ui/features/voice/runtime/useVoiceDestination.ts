import { useCallback, useEffect, useRef, useState } from 'react';
import {
  startingDestination, voiceDestinationKey,
  type AgentChoice, type ProjectOption, type VoiceDestination,
} from '../model/destination.js';
import { rememberLastPersonalBot } from '../model/last-personal-bot.js';

export interface OpenProject { repositoryId: string; repositoryName: string; hasChat: boolean }
export interface VoiceDestinationState {
  destination: VoiceDestination;
  agentPick: AgentChoice | null;
  selectionRevision: number;
  chooseDestination: (destination: VoiceDestination) => void;
  chooseAgent: (agent: AgentChoice | null, destinationId: string) => void;
}
interface Selection {
  accountId: string | null;
  destination: VoiceDestination | null;
  pick: { scope: string; choice: AgentChoice } | null;
  revision: number;
}
const NO_PROJECTS: readonly ProjectOption[] = [];
const initial = (accountId: string | null, revision: number): Selection => ({
  accountId, destination: null, pick: null, revision,
});

/** One explicit account-scoped selection. Browsing never participates in the selection transition. */
export function useVoiceDestination(
  open: OpenProject | null,
  projects: readonly ProjectOption[] = NO_PROJECTS,
  accountId: string | null = null,
  defaultBotId: string | null = null,
): VoiceDestinationState {
  const [selection, setSelection] = useState(() => initial(accountId, 0));
  const latest = useRef(selection);
  if (latest.current.accountId !== accountId) latest.current = initial(accountId, latest.current.revision + 1);
  else if (selection.accountId === accountId) latest.current = selection;
  const current = latest.current;
  useEffect(() => { if (selection.accountId !== accountId) setSelection(latest.current); }, [accountId, selection.accountId]);
  const update = useCallback((transition: (value: Selection) => Selection) => {
    const value = transition(latest.current); latest.current = value; setSelection(value);
  }, []);
  const destination = startingDestination(open, current.destination, projects, defaultBotId);
  const scope = voiceDestinationKey(destination);
  const chooseDestination = useCallback((next: VoiceDestination) => {
    if (next.kind === 'tasks' && next.conversationId) rememberLastPersonalBot(accountId, next.conversationId);
    update(value => {
      const pendingTerminal = value.destination?.kind !== 'project' && next.kind === 'project'
        && value.pick?.scope === 'tasks' && value.pick.choice.kind === 'terminal' ? value.pick.choice : null;
      return { ...value, destination: next, revision: value.revision + 1,
        pick: pendingTerminal ? { scope: voiceDestinationKey(next), choice: pendingTerminal } : null };
    });
  }, [accountId, update]);
  const chooseAgent = useCallback((choice: AgentChoice | null, destinationId: string) => {
    update(value => {
      const target = value.destination ?? { kind: 'tasks' as const };
      const targetScope = voiceDestinationKey(target);
      const providedScope = target.kind === 'project' && destinationId === target.repositoryId ? targetScope : destinationId;
      if (providedScope !== targetScope || (target.kind === 'tasks' && target.conversationId)) return value;
      return { ...value, pick: choice ? { scope: targetScope, choice } : null,
        revision: value.revision + 1 };
    });
  }, [update]);
  return { destination, agentPick: current.pick?.scope === scope ? current.pick.choice : null,
    selectionRevision: current.revision, chooseDestination, chooseAgent };
}
