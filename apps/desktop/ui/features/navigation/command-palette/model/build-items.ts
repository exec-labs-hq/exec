import type { TaskSummary } from '../../../../entities/harness/model/tasks.js';
import type { Workspace } from '../../../../entities/workspace/model/workspace.js';
import { FolderGlyph, RepoGlyph, TaskConversationGlyph } from '../../../../components/icons/index.js';
import { DESTINATION_ITEMS } from './destinations.js';
import type { PaletteItem } from './types.js';

export interface PaletteSources {
  workspace: Pick<Workspace, 'repositories' | 'threads'>;
  tasks: readonly TaskSummary[];
}

/** Native timestamps arrive in seconds or milliseconds depending on the producer. */
export function toMillis(timestamp: number): number {
  return timestamp < 1_000_000_000_000 ? timestamp * 1_000 : timestamp;
}

function joinDetail(parts: ReadonlyArray<string | null | undefined>): string | undefined {
  const text = parts.filter(Boolean).join(' · ');
  return text || undefined;
}

/** Flattens every searchable entity into one list. Pure, so it is safe to memoize on its inputs. */
export function buildPaletteItems({ workspace, tasks }: PaletteSources): PaletteItem[] {
  const repositoryNames = new Map(workspace.repositories.map((repository) => [repository.id, repository.name]));

  const taskItems = tasks
    .filter((task) => task.archivedAt == null)
    .map((task): PaletteItem => ({
      id: `task:${task.conversationId}`,
      label: task.title,
      auxiliaryData: {
        group: task.purpose === 'personal' ? 'Bots' : 'Earlier tasks',
        kind: 'task',
        icon: TaskConversationGlyph,
        detail: joinDetail([task.harnessDisplayName, task.modelDisplayName]),
        updatedAt: toMillis(task.updatedAt),
        keywords: [task.harnessDisplayName ?? '', task.modelDisplayName ?? ''],
        action: { type: 'open-task', conversationId: task.conversationId },
      },
    }));

  const worktreeItems = workspace.threads
    .filter((thread) => thread.state === 'active')
    .map((thread): PaletteItem => {
      const repositoryName = repositoryNames.get(thread.repositoryId);
      return {
        id: `thread:${thread.id}`,
        label: thread.title,
        auxiliaryData: {
          group: 'Worktrees',
          kind: 'worktree',
          icon: RepoGlyph,
          detail: joinDetail([repositoryName, thread.branch]),
          updatedAt: toMillis(thread.lastActive),
          keywords: [thread.branch, repositoryName ?? '', thread.loopName ?? ''],
          action: { type: 'navigate', target: `thread:${thread.id}` },
        },
      };
    });

  const projectItems = workspace.repositories.map((repository): PaletteItem => ({
    id: `project:${repository.id}`,
    label: repository.name,
    auxiliaryData: {
      group: 'Projects',
      kind: 'project',
      icon: FolderGlyph,
      detail: 'Start new work',
      keywords: [repository.path, repository.baseBranch],
      action: { type: 'start-work', repositoryId: repository.id },
    },
  }));

  return [...taskItems, ...worktreeItems, ...projectItems, ...DESTINATION_ITEMS];
}
