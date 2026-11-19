import type { PersonalDestinationPage, PersonalDestinationQuery } from '../../../platform/tauri/harness/personal-identity.js';
import { noWorktreeSentence, TASKS_DESTINATION, type ProjectOption, type VoiceDestination } from './destination.js';
import { matchName, squash } from './voice-match.js';

type Answer = { output: Record<string, unknown>; destination?: VoiceDestination };
type Lookup = (query: PersonalDestinationQuery) => Promise<PersonalDestinationPage>;
const error = (message: string, extra: Record<string, unknown> = {}): Answer => ({ output: { ok: false, error: message, ...extra } });

/** Indexed native bot lookup; a truncated result can never establish a unique name. */
export async function spokenDestination(
  args: Record<string, unknown>, projects: readonly ProjectOption[], lookup: Lookup,
): Promise<Answer> {
  const name = typeof args.name === 'string' ? args.name.trim() : '';
  const kind = args.kind;
  if (kind !== undefined && kind !== 'bot' && kind !== 'project' && kind !== 'new_bot') return error('Choose a bot or a project.');
  const personalAlias = kind === undefined && ['tasks', 'task', 'personal', 'newbot'].includes(squash(name));
  if (kind === 'new_bot') {
    return { destination: TASKS_DESTINATION, output: { ok: true, workGoesTo: 'New bot' } };
  }
  if (!name || [...name].length > 80 || /\p{Cc}/u.test(name)) return error('Which bot or project? Say its name.');
  const projectMatch = kind === 'bot' ? { kind: 'none' as const } : matchName(name, projects, project => project.repositoryName);
  const projectHits = projectMatch.kind === 'one' ? [projectMatch.item] : projectMatch.kind === 'many' ? projectMatch.items : [];
  let page: PersonalDestinationPage = { items: [], nextCursor: null };
  if (kind !== 'project') {
    page = await lookup({ query: name, match: 'exact', limit: 16 });
    if (!personalAlias && page.items.length === 0 && page.nextCursor === null) page = await lookup({ query: name, match: 'prefix', limit: 16 });
  }
  if (personalAlias && page.items.length === 0 && page.nextCursor === null && projectHits.length === 0) {
    return { destination: TASKS_DESTINATION, output: {ok: true, workGoesTo: 'New bot'} };
  }
  const choices = [
    ...(personalAlias ? [{kind:'new_bot', name:'New bot'}] : []),
    ...page.items.map(bot => ({ kind: 'bot', name: bot.title })),
    ...projectHits.map(project => ({ kind: 'project', name: project.repositoryName })),
  ];
  if (page.nextCursor !== null || choices.length > 1) return error('That matches more than one destination. Ask which bot or project, using a more specific name.', { choices, more: page.nextCursor !== null });
  if (choices.length === 0) return error(`There is no available ${kind ?? 'bot or project'} called "${name}".`);
  const bot = page.items[0];
  if (bot) return { destination: { kind: 'tasks', conversationId: bot.conversationId }, output: { ok: true, workGoesTo: bot.title } };
  const project = projectHits[0]!;
  if (!project.threadId) return error(noWorktreeSentence(project.repositoryName));
  return {
    destination: { kind: 'project', repositoryId: project.repositoryId, repositoryName: project.repositoryName },
    output: { ok: true, workGoesTo: project.repositoryName },
  };
}
