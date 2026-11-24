/**
 * What each spoken function does to the call, and what the voice model is told about it.
 *
 * Why: the delegate model hears names as speech recognition spelled them ("Exact" for "Exec"), so a
 * name is matched forgivingly, and a miss answers with what is available rather than a bare error.
 * Every answer is plain data the model reads and paraphrases aloud, so it states the outcome and
 * never an internal.
 * How it fits: `useVoiceTools` calls `runVoiceTool` for each `voice:tool_call`. The state it changes
 * (where work goes, which agent) is the same state the pill shows, so a spoken change and a clicked
 * one can never disagree.
 *
 * Pure data in and out so every rule is tested without a screen.
 */

import {
  noWorktreeSentence,
  type VoiceDestination,
} from './destination.js';
import { isPersonalBotDestination, voiceAgentOptions } from './voice-agent-options.js';
import { chooseAgent } from './voice-choose-agent.js';
import { matchName, squash } from './voice-match.js';
import { placeName, type VoiceToolContext, type VoiceToolOutput } from './voice-tool-context.js';

export { matchName, squash };
export type { VoiceToolContext, VoiceToolOutput };

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const names = (items: readonly { repositoryName: string }[]): string[] => items.map((item) => item.repositoryName);

export function runVoiceTool(name: string, args: Record<string, unknown>, context: VoiceToolContext): VoiceToolOutput {
  switch (name) {
    case 'list_options':
      return listOptions(context);
    case 'switch_project':
      return switchProject(text(args.project), context);
    case 'choose_agent':
      return chooseAgent({ agent: text(args.agent), model: text(args.model), effort: text(args.effort) }, context);
    default:
      return { ok: false, error: 'There is no such function.' };
  }
}

/** Match call state: a pending Tasks terminal follows the first explicit project choice. */
export function moveTo(context: VoiceToolContext, destination: VoiceDestination): void {
  const pending = context.destination.kind === 'tasks' && destination.kind === 'project'
    && context.agentPick?.kind === 'terminal' ? context.agentPick : null;
  context.chooseDestination(destination);
  context.destination = destination;
  context.agentPick = pending;
}

function listOptions(context: VoiceToolContext): VoiceToolOutput {
  const { destination, projects, agentPick, effective } = context;
  const ready = voiceAgentOptions(context);
  const pick = isPersonalBotDestination(destination) && agentPick?.kind === 'terminal' ? null : agentPick;
  const now = pick ?? effective ?? null;
  const agent = ready.find((item) => item.harnessId === now?.harnessId);
  const catalog = agent?.catalog ?? [];
  const model = catalog.find((item) => item.id === now?.modelId) ?? catalog.find((item) => item.isDefault) ?? catalog[0];
  return {
    ok: true,
    workGoesTo: placeName(destination),
    agentChosenOnThisCall: pick?.harnessId ?? null,
    projects: names(projects),
    agents: ready.map((item) => ({ name: item.name, models: item.models })),
    ...(agent ? {
      working: {
        agent: agent.name,
        ...(model ? { model: model.id, effort: model.efforts.find((rung) => rung.id === model.effort)?.name ?? null, efforts: model.efforts.map((rung) => rung.name) } : {}),
      },
    } : {}),
  };
}

function switchProject(wanted: string, context: VoiceToolContext): VoiceToolOutput {
  const { projects } = context;
  if (wanted === '') return { ok: false, error: 'Which project?', projects: names(projects) };
  const match = matchName(wanted, projects, (project) => project.repositoryName);
  if (match.kind === 'many') {
    return { ok: false, error: 'That could be more than one project. Ask which.', projects: names(match.items) };
  }
  if (match.kind === 'none') {
    return { ok: false, error: `There is no project called "${wanted}".`, projects: names(projects) };
  }
  const project = match.item;
  if (project.threadId === null) return { ok: false, error: noWorktreeSentence(project.repositoryName) };
  moveTo(context, { kind: 'project', repositoryId: project.repositoryId, repositoryName: project.repositoryName });
  return { ok: true, workGoesTo: project.repositoryName };
}
