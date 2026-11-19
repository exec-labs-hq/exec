/**
 * Where spoken work goes, and which agent does it.
 *
 * Why: a spoken request has no composer to show its target, so the target must be decided by rule
 * and shown on the call. Two destinations exist. Tasks is the default: the Personal coordinator, no
 * project needed. Project is the project that is open: a coding agent working in that worktree.
 * Rules, in the order they apply, and why they never swap an agent behind the person's back:
 *
 *   explicit pick  >  the chat already open  >  the project's saved voice agent  >  the agent used
 *   last, if it is ready  >  the first ready agent
 *
 * An agent the person chose (pick, open chat, saved) that is not ready is refused out loud, never
 * replaced, because a different agent has different tools, cost and access.
 * Pure data in and out so every rule is tested without a screen.
 */

import type { VoiceModelInfo } from './voice-effort.js';

export interface AgentChoice {
  /** Explicit terminal selections have a separate launch path, with no managed chat model. */
  kind?: 'terminal';
  harnessId: string;
  modelId: string | null;
}

/** One agent that is ready right now, from the live inventory. `models` empty means no catalog. */
export interface ReadyAgent {
  kind?: 'terminal';
  harnessId: string;
  name: string;
  models: readonly string[];
  /** The same models with their names and effort ladders, when the catalog is known. */
  catalog?: readonly VoiceModelInfo[];
}

export type VoiceDestination =
  | { kind: 'tasks'; conversationId?: string | null }
  | { kind: 'project'; repositoryId: string; repositoryName: string };

export const TASKS_DESTINATION: VoiceDestination = { kind: 'tasks' };

/** A missing id means New bot for compatibility, never whichever conversation is on screen. */
export const voiceDestinationKey = (destination: VoiceDestination): string => destination.kind === 'project'
  ? `project:${destination.repositoryId}` : destination.conversationId ? `personal:${destination.conversationId}` : 'tasks';

/**
 * A project voice can send work to. `threadId` is the worktree that receives it: the most recently
 * used one that is not archived. `null` means the project has none, which voice never creates
 * on its own, because a worktree is a branch and a folder the person should choose.
 */
export interface ProjectOption {
  repositoryId: string;
  repositoryName: string;
  threadId: string | null;
}

/** What the voice says when a project has nowhere to send work. */
export const noWorktreeSentence = (name: string): string =>
  `${name} has no worktree yet. Open it once in Exec, then ask me again.`;

/** Every project, the one with a worktree used most recently first, then by name. */
export function projectOptions(
  repositories: readonly { id: string; name: string }[],
  threads: readonly { id: string; repositoryId: string; state: string; lastActive: number }[],
): ProjectOption[] {
  const latest = new Map<string, { id: string; lastActive: number }>();
  for (const thread of threads) {
    if (thread.state !== 'active') continue;
    const best = latest.get(thread.repositoryId);
    if (!best || thread.lastActive > best.lastActive) latest.set(thread.repositoryId, thread);
  }
  return repositories
    .map((repository) => ({
      repositoryId: repository.id,
      repositoryName: repository.name,
      threadId: latest.get(repository.id)?.id ?? null,
      lastActive: latest.get(repository.id)?.lastActive ?? -1,
    }))
    .sort((a, b) => b.lastActive - a.lastActive || a.repositoryName.localeCompare(b.repositoryName))
    .map(({ lastActive: _lastActive, ...option }) => option);
}

export type AgentSource = 'pick' | 'chat' | 'saved' | 'last' | 'first';

export type AgentResolution =
  | { kind: 'agent'; agent: AgentChoice; source: AgentSource }
  | { kind: 'unready'; harnessId: string; source: 'pick' | 'chat' | 'saved' }
  | { kind: 'none_ready' };

export interface AgentResolutionInput {
  /** Chosen on the call for this project. */
  pick: AgentChoice | null;
  /** The chat that is open in the project, which voice continues by default. */
  openChat: AgentChoice | null;
  /** The project's remembered voice agent. */
  saved: AgentChoice | null;
  /** The agent used last anywhere. A hint only, used when it is ready. */
  last: AgentChoice | null;
  ready: readonly ReadyAgent[];
}

/** A model the agent no longer lists falls back to the agent's own default rather than failing. */
function usableModel(agent: ReadyAgent, modelId: string | null): string | null {
  if (modelId === null) return null;
  return agent.models.length === 0 || agent.models.includes(modelId) ? modelId : null;
}

export function resolveProjectAgent(input: AgentResolutionInput): AgentResolution {
  const named: Array<[AgentChoice | null, 'pick' | 'chat' | 'saved']> = [
    [input.pick, 'pick'],
    [input.openChat, 'chat'],
    [input.saved, 'saved'],
  ];
  for (const [choice, source] of named) {
    if (!choice) continue;
    const agent = input.ready.find((item) => item.harnessId === choice.harnessId);
    if (!agent) return { kind: 'unready', harnessId: choice.harnessId, source };
    return {
      kind: 'agent',
      agent: { harnessId: agent.harnessId, modelId: usableModel(agent, choice.modelId) },
      source,
    };
  }
  const last = input.last && input.ready.find((item) => item.harnessId === input.last?.harnessId);
  if (last && input.last) {
    return {
      kind: 'agent',
      agent: { harnessId: last.harnessId, modelId: usableModel(last, input.last.modelId) },
      source: 'last',
    };
  }
  const first = input.ready[0];
  return first
    ? { kind: 'agent', agent: { harnessId: first.harnessId, modelId: null }, source: 'first' }
    : { kind: 'none_ready' };
}

/** What the voice says when it cannot start the work. Plain words, no internals. */
export const NO_AGENT_READY = 'No coding agent is ready. Connect one in Settings, then ask again.';
export const unreadyAgentSentence = (name: string): string =>
  `${name} isn't ready. Tell me which agent to use, or choose one on the call.`;

const LABEL_SEPARATOR = ' - ';

/** What the call shows: `Tasks`, or `project - agent`. */
export function destinationLabel(destination: VoiceDestination, agentName: string | null, personalName?: string | null): string {
  if (destination.kind === 'tasks') return personalName || (destination.conversationId ? 'Bot' : 'New bot');
  return agentName ? `${destination.repositoryName}${LABEL_SEPARATOR}${agentName}` : destination.repositoryName;
}

/**
 * A label in its two parts, so a long project name can be shortened without losing the agent,
 * which is the part that tells the person who will do the work. Splits at the last separator.
 */
export function splitDestinationLabel(label: string): { place: string; agent: string | null } {
  const at = label.lastIndexOf(LABEL_SEPARATOR);
  if (at <= 0) return { place: label, agent: null };
  return { place: label.slice(0, at), agent: label.slice(at + LABEL_SEPARATOR.length) };
}

/**
 * The destination a call starts in: always Tasks. Voice is for getting things done without looking,
 * and Tasks needs no project, so the same hotkey does the same thing wherever the person is. Work
 * goes to a project only when the person says so ("switch to Vox") or picks it on the call, and that
 * choice holds for any project that still exists. A pick of a project that has since been removed is
 * dropped rather than followed to nowhere.
 */
export function startingDestination(
  open: { repositoryId: string; repositoryName: string; hasChat: boolean } | null,
  picked: VoiceDestination | null,
  projects: readonly ProjectOption[] = [],
  defaultBotId: string | null = null,
): VoiceDestination {
  if (picked?.kind === 'tasks') return picked;
  if (picked?.kind === 'project') {
    const known = open?.repositoryId === picked.repositoryId
      || projects.some((project) => project.repositoryId === picked.repositoryId);
    if (known) return picked;
  }
  return defaultBotId ? { kind: 'tasks', conversationId: defaultBotId } : TASKS_DESTINATION;
}
