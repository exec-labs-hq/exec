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
  TASKS_DESTINATION,
  type AgentChoice,
  type ProjectOption,
  type ReadyAgent,
  type VoiceDestination,
} from './destination.js';

/**
 * A working copy of the call's state. Tools in one run act in order but React has not rendered
 * between them, so each tool records what it changed here, and the next one starts from that.
 */
export interface VoiceToolContext {
  destination: VoiceDestination;
  projects: readonly ProjectOption[];
  ready: readonly ReadyAgent[];
  /** The agent picked on this call for the current project, if any. */
  agentPick: AgentChoice | null;
  chooseDestination(destination: VoiceDestination): void;
  chooseAgent(agent: AgentChoice | null): void;
}

export type VoiceToolOutput = Record<string, unknown>;

type Match<T> = { kind: 'one'; item: T } | { kind: 'many'; items: T[] } | { kind: 'none' };

/** Letters and digits only, lower case, accents folded: "Claude-Code" and "claude code" are the same. */
export const squash = (text: string): string =>
  text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

const FILLERS = new Set(['the', 'project', 'repository', 'repo', 'workspace', 'agent', 'model']);
const EXEC_HOMOPHONES = new Set(['exact', 'exac', 'xac', 'exek', 'exect']);

function cleanQuery(text: string): string {
  const tokens = text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/gu)
    .filter(Boolean);
  while (tokens.length > 1 && FILLERS.has(tokens[0]!)) tokens.shift();
  while (tokens.length > 1 && FILLERS.has(tokens.at(-1)!)) tokens.pop();
  return tokens.map((token) => (EXEC_HOMOPHONES.has(token) ? 'exec' : token)).join('');
}

function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = prev[j]!;
      prev[j] = a[i - 1] === b[j - 1] ? diag : 1 + Math.min(diag, temp, prev[j - 1]!);
      diag = temp;
    }
  }
  return prev[b.length]!;
}

/**
 * The best match for what the person said: exact, then a name that starts with it, then one that
 * contains it, then a close spelling match. A tier with several matches is ambiguous and is reported
 * as such, never guessed.
 */
export function matchName<T>(query: string, items: readonly T[], nameOf: (item: T) => string): Match<T> {
  const wanted = cleanQuery(query);
  if (wanted === '') return { kind: 'none' };
  const tiers: Array<(name: string) => boolean> = [
    (name) => name === wanted,
    (name) => name.startsWith(wanted),
    (name) => wanted.length >= 3 && name.includes(wanted),
    (name) =>
      wanted.length >= 4 &&
      name.length >= 3 &&
      editDistance(name, wanted) <= (Math.min(name.length, wanted.length) >= 5 ? 2 : 1),
  ];
  for (const test of tiers) {
    const hits = items.filter((item) => test(squash(nameOf(item))));
    if (hits.length === 1) return { kind: 'one', item: hits[0] as T };
    if (hits.length > 1) return { kind: 'many', items: hits };
  }
  return { kind: 'none' };
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const names = (items: readonly { repositoryName: string }[]): string[] => items.map((item) => item.repositoryName);

export function runVoiceTool(name: string, args: Record<string, unknown>, context: VoiceToolContext): VoiceToolOutput {
  switch (name) {
    case 'list_options':
      return listOptions(context);
    case 'switch_project':
      return switchProject(text(args.project), context);
    case 'choose_agent':
      return chooseAgent(text(args.agent), text(args.model), context);
    default:
      return { ok: false, error: 'There is no such function.' };
  }
}

/** Match call state: a pending Tasks terminal follows the first explicit project choice. */
function moveTo(context: VoiceToolContext, destination: VoiceDestination): void {
  const pending = context.destination.kind === 'tasks' && destination.kind === 'project'
    && context.agentPick?.kind === 'terminal' ? context.agentPick : null;
  context.chooseDestination(destination);
  context.destination = destination;
  context.agentPick = pending;
}

function where(destination: VoiceDestination): string {
  return destination.kind === 'tasks' ? 'Tasks' : destination.repositoryName;
}

function listOptions({ destination, projects, ready, agentPick }: VoiceToolContext): VoiceToolOutput {
  return {
    ok: true,
    workGoesTo: where(destination),
    agentChosenOnThisCall: agentPick?.harnessId ?? null,
    projects: names(projects),
    agents: ready.map((agent) => ({ name: agent.name, models: agent.models })),
  };
}

function switchProject(wanted: string, context: VoiceToolContext): VoiceToolOutput {
  const { projects } = context;
  if (wanted === '') return { ok: false, error: 'Which project?', projects: names(projects) };
  if (squash(wanted) === 'tasks' || squash(wanted) === 'task') {
    moveTo(context, TASKS_DESTINATION);
    return { ok: true, workGoesTo: 'Tasks' };
  }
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

function chooseAgent(wanted: string, wantedModel: string, context: VoiceToolContext): VoiceToolOutput {
  const { ready, destination } = context;
  if (destination.kind !== 'project') {
    return { ok: false, error: 'Agents are chosen per project, and work is going to Tasks. Switch to a project first.' };
  }
  const available = ready.map((agent) => agent.name);
  if (ready.length === 0) return { ok: false, error: 'No coding agent is ready. Connect one in Settings.' };
  const agentMatch = matchName(wanted, ready, (agent) => agent.name);
  if (agentMatch.kind === 'many') return { ok: false, error: 'That could be more than one agent. Ask which.', agents: agentMatch.items.map((a) => a.name) };
  if (agentMatch.kind === 'none') return { ok: false, error: `There is no ready agent called "${wanted}".`, agents: available };
  const agent = agentMatch.item;

  let modelId: string | null = null;
  if (wantedModel !== '') {
    if (agent.models.length === 0) {
      return { ok: false, error: `${agent.name} does not list models, so its default is used.`, agents: available };
    }
    const modelMatch = matchName(wantedModel, agent.models, (model) => model);
    if (modelMatch.kind !== 'one') {
      return { ok: false, error: `${agent.name} has no model called "${wantedModel}".`, models: agent.models };
    }
    modelId = modelMatch.item;
  }
  const choice: AgentChoice = { ...(agent.kind === 'terminal' ? { kind: 'terminal' } : {}), harnessId: agent.harnessId, modelId };
  context.chooseAgent(choice);
  context.agentPick = choice;
  return { ok: true, workGoesTo: where(destination), agent: agent.name, model: modelId ?? 'default' };
}
