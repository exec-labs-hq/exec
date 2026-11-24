/**
 * "Use Opus", "switch to Codex", "set effort to max": the one spoken choice of agent, model and effort.
 *
 * Why: the three are one decision to the person, so they are one function. Everything is checked
 * before anything changes, so a refused effort never leaves a half-applied model switch behind. Naming
 * only an effort keeps the agent and model the pill already shows. A miss answers with what is on offer.
 */

import type { AgentChoice, ReadyAgent } from './destination.js';
import { isPersonalBotDestination, matchVoiceAgent, voiceAgentOptions } from './voice-agent-options.js';
import { matchEffort, type VoiceModelInfo } from './voice-effort.js';
import { matchName } from './voice-match.js';
import { placeName, type VoiceToolContext, type VoiceToolOutput } from './voice-tool-context.js';

export interface SpokenChoice { agent: string; model: string; effort: string }

const fail = (error: string, extra: Record<string, unknown> = {}): VoiceToolOutput => ({ ok: false, error, ...extra });
const inList = (items: readonly { name: string }[]): string[] => items.map((item) => item.name);

export function chooseAgent(spoken: SpokenChoice, context: VoiceToolContext): VoiceToolOutput {
  const { ready, destination } = context;
  if (spoken.agent === '' && spoken.model === '' && spoken.effort === '') return fail('Which agent, model or effort level?');
  if (ready.length === 0) return fail('No coding agent is ready. Connect one in Settings.');
  const personalBot = isPersonalBotDestination(destination);
  const options = voiceAgentOptions(context);
  const available = inList(options);
  const changing = spoken.agent !== '' || spoken.model !== '';
  if (changing && context.agentFixed) {
    return fail('This Task keeps its own agent and model. Only the effort level can change here.');
  }
  const base = context.agentPick ?? context.effective ?? null;

  let agent: ReadyAgent | undefined;
  if (spoken.agent !== '') {
    const match = matchVoiceAgent(spoken.agent, options);
    if (match.kind === 'many') return fail('That could be more than one agent. Ask which.', { agents: inList(match.items) });
    if (match.kind === 'one') agent = match.item;
    else {
      // Explain an explicit request for a terminal without offering it as a bot choice.
      const excluded = personalBot ? matchVoiceAgent(spoken.agent, ready) : null;
      if (excluded?.kind === 'one' && excluded.item.kind === 'terminal') agent = excluded.item;
      else return fail(`There is no ready agent called "${spoken.agent}".`, { agents: available });
    }
  } else {
    agent = ready.find((item) => item.harnessId === base?.harnessId);
    if (!agent) return fail('No agent is chosen yet. Say which agent to use.', { agents: available });
  }
  if (agent.kind === 'terminal' && personalBot) {
    return fail(`${agent.name} is a terminal agent and can only work in a project, not a personal bot. Switch to a project or choose a coding agent.`, { agents: available });
  }
  if (agent.kind === 'terminal' && (spoken.model !== '' || spoken.effort !== '')) {
    return fail(`${agent.name} is a terminal agent, so its model and effort are its own.`, { agents: available });
  }

  const catalog = agent.catalog ?? [];
  let modelId: string | null = changing ? null : base?.modelId ?? null;
  if (spoken.model !== '') {
    if (agent.models.length === 0 && catalog.length === 0) {
      return fail(`${agent.name} does not list models, so its default is used.`, { agents: available });
    }
    const named = catalog.length > 0 ? matchModel(spoken.model, catalog) : null;
    const match = named ?? matchName(spoken.model, agent.models, (id) => id);
    if (match.kind !== 'one') {
      return fail(`${agent.name} has no model called "${spoken.model}".`, { models: catalog.length > 0 ? inList(catalog) : agent.models });
    }
    modelId = typeof match.item === 'string' ? match.item : match.item.id;
  }

  const model = catalog.find((item) => item.id === modelId) ?? catalog.find((item) => item.isDefault) ?? catalog[0];
  let rung: { id: string; name: string } | null = null;
  if (spoken.effort !== '') {
    if (!model) return fail(`${agent.name} has not reported its models yet, so its effort levels are not known. Try again in a moment.`);
    if (model.efforts.length === 0) return fail(`${model.name} has no effort levels to choose from.`);
    const match = matchEffort(spoken.effort, model);
    if (match.kind !== 'one') {
      return fail(`${model.name} has no effort level called "${spoken.effort}".`, {
        efforts: inList(model.efforts), ...(match.kind === 'many' ? { ambiguous: true } : {}),
      });
    }
    rung = match.item;
  }
  if (!changing && !rung) return fail('Which model or effort level?');

  if (changing) {
    const choice: AgentChoice = { ...(agent.kind === 'terminal' ? { kind: 'terminal' } : {}), harnessId: agent.harnessId, modelId };
    context.chooseAgent(choice);
    context.agentPick = choice;
  }
  if (rung && model) context.setEffort?.(model.id, rung.id);
  return {
    ok: true,
    workGoesTo: placeName(destination),
    agent: agent.name,
    model: modelId ?? (changing ? 'default' : model?.id ?? 'default'),
    ...(rung ? { effort: rung.name } : {}),
  };
}

function matchModel(wanted: string, catalog: readonly VoiceModelInfo[]) {
  const byName = matchName(wanted, catalog, (item) => item.name);
  return byName.kind === 'none' ? matchName(wanted, catalog, (item) => item.id) : byName;
}
