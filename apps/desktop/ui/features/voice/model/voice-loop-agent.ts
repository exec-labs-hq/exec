import type { ReadyAgent } from './destination.js';
import { matchName, type VoiceToolContext, type VoiceToolOutput } from './voice-tools.js';

export function selectChatAgent(
  wantedAgent: string,
  wantedModel: string,
  context: VoiceToolContext,
): { ok: true; agent: ReadyAgent; modelId: string | null } | { ok: false; output: VoiceToolOutput } {
  const chatAgents = context.ready.filter((item) => item.kind !== 'terminal');
  const available = chatAgents.map((item) => item.name);
  if (chatAgents.length === 0) {
    return { ok: false, output: { ok: false, error: 'No coding agent is ready. Connect one in Settings.' } };
  }

  let agent: ReadyAgent;
  if (wantedAgent !== '') {
    const match = matchName(wantedAgent, chatAgents, (item) => item.name);
    if (match.kind === 'many') {
      return { ok: false, output: { ok: false, error: 'That could be more than one agent. Ask which.', agents: match.items.map((a) => a.name) } };
    }
    if (match.kind === 'none') {
      return { ok: false, output: { ok: false, error: `There is no ready coding agent called "${wantedAgent}".`, agents: available } };
    }
    agent = match.item;
  } else {
    const picked = context.agentPick && context.agentPick.kind !== 'terminal'
      ? chatAgents.find((item) => item.harnessId === context.agentPick!.harnessId)
      : undefined;
    agent = picked ?? chatAgents[0]!;
    if (wantedModel === '' && picked) {
      return { ok: true, agent, modelId: context.agentPick!.modelId };
    }
  }

  if (wantedModel === '') return { ok: true, agent, modelId: null };
  if (agent.models.length === 0) {
    return { ok: false, output: { ok: false, error: `${agent.name} does not list models, so its default is used.`, agents: available } };
  }
  const modelMatch = matchName(wantedModel, agent.models, (item) => item);
  if (modelMatch.kind !== 'one') {
    return { ok: false, output: { ok: false, error: `${agent.name} has no model called "${wantedModel}".`, models: agent.models } };
  }
  return { ok: true, agent, modelId: modelMatch.item };
}
