import type { ReadyAgent, VoiceDestination } from './destination.js';
import { agentChoices } from './model-choices.js';
import { matchName, squash, type Match } from './voice-match.js';
import type { VoiceToolContext } from './voice-tool-context.js';

export const isPersonalBotDestination = (destination: VoiceDestination): boolean =>
  destination.kind === 'tasks' && Boolean(destination.conversationId);

export function voiceAgentOptions({ destination, ready, agentPick, effective }: VoiceToolContext): readonly ReadyAgent[] {
  const candidates = isPersonalBotDestination(destination) ? ready.filter((agent) => agent.kind !== 'terminal') : ready;
  const current = agentPick ?? effective;
  // The companion keeps an unavailable bound Chat visible. Reserve its row without offering it for selection.
  const choices = current && current.kind !== 'terminal' && !candidates.some((agent) => agent.harnessId === current.harnessId)
    ? [{ harnessId: current.harnessId, name: current.harnessId }, ...candidates]
    : candidates;
  const offered = new Set(agentChoices(choices, current?.harnessId ?? null).map((choice) => choice.id));
  return candidates.filter((agent) => offered.delete(agent.harnessId));
}

const providerName = (agent: ReadyAgent): string =>
  agent.kind === 'terminal' ? agent.name.replace(/\s+\(terminal\)$/i, '') : agent.name;

export function matchVoiceAgent(spoken: string, agents: readonly ReadyAgent[]): Match<ReadyAgent> {
  const phrase = spoken.trim();
  const prefix = /^(chat|terminal)[\s:()-]+/i.exec(phrase);
  const suffix = /[\s:()-]+(chat|terminal)\)?$/i.exec(phrase);
  const mode = (prefix?.[1] ?? suffix?.[1])?.toLowerCase();
  if (mode) {
    const provider = prefix ? phrase.slice(prefix[0].length) : phrase.slice(0, suffix?.index);
    return matchName(provider, agents.filter((agent) => (agent.kind ?? 'chat') === mode), providerName);
  }

  // Unqualified providers prefer Chat where both modes are available. Terminal-only
  // provider names still take part in the same exact, prefix, and fuzzy match tiers.
  const chatNames = new Set(agents.filter((agent) => agent.kind !== 'terminal').map((agent) => squash(agent.name)));
  return matchName(phrase, agents.filter((agent) =>
    agent.kind !== 'terminal' || !chatNames.has(squash(providerName(agent)))), providerName);
}
