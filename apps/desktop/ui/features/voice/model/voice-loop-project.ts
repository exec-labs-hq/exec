import { noWorktreeSentence, type ProjectOption } from './destination.js';
import { matchName, type VoiceToolContext, type VoiceToolOutput } from './voice-tools.js';

export function selectProject(
  wanted: string,
  context: VoiceToolContext,
): { ok: true; project: ProjectOption } | { ok: false; output: VoiceToolOutput } {
  const { projects, destination } = context;
  const available = projects.map((item) => item.repositoryName);
  if (wanted !== '') {
    const match = matchName(wanted, projects, (item) => item.repositoryName);
    if (match.kind === 'many') {
      return { ok: false, output: { ok: false, error: 'That could be more than one project. Ask which.', projects: match.items.map((p) => p.repositoryName) } };
    }
    if (match.kind === 'none') {
      return { ok: false, output: { ok: false, error: `There is no project called "${wanted}".`, projects: available } };
    }
    if (match.item.threadId === null) {
      return { ok: false, output: { ok: false, error: noWorktreeSentence(match.item.repositoryName) } };
    }
    return { ok: true, project: match.item };
  }
  if (destination.kind === 'project') {
    const active = projects.find((item) => item.repositoryId === destination.repositoryId);
    if (active && active.threadId !== null) return { ok: true, project: active };
    if (active) return { ok: false, output: { ok: false, error: noWorktreeSentence(active.repositoryName) } };
  }
  const usable = projects.filter((item) => item.threadId !== null);
  if (usable.length === 1) return { ok: true, project: usable[0]! };
  return { ok: false, output: { ok: false, error: 'Which project should this Loop run in?', projects: available } };
}
