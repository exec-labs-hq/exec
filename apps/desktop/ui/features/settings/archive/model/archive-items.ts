import { appearanceOf, type PersonalAppearanceId } from '../../../../entities/harness/model/personal-appearance.js';
import type { TaskSummary } from '../../../../entities/harness/model/tasks.js';
import type { Workspace } from '../../../../entities/workspace/model/workspace.js';
import { worktreeDisplayName } from '../../../../entities/workspace/model/worktree-name.js';

export type ArchiveFilter = 'all' | 'project' | 'task';
export interface ArchiveItem {
  key: string;
  kind: 'project' | 'task';
  id: string;
  title: string;
  subtitle: string;
  archivedAt: number | null;
  folderMissing: boolean;
  appearance?: PersonalAppearanceId;
}

/** Kind comes from the source collection. IDs and project names stay opaque. */
export function archiveItems(
  workspace: Workspace,
  tasks: TaskSummary[],
): ArchiveItem[] {
  return [
    ...workspace.threads.map((thread): ArchiveItem => ({
      key: JSON.stringify(['project', thread.id]),
      kind: 'project',
      id: thread.id,
      title: worktreeDisplayName(thread),
      subtitle:
        workspace.repositories.find(
          (project) => project.id === thread.repositoryId,
        )?.name ?? 'Project',
      archivedAt: thread.archivedAt ?? null,
      folderMissing: !thread.archiveCommit,
    })),
    ...tasks.map((task): ArchiveItem => ({
      key: JSON.stringify(['task', task.conversationId]),
      kind: 'task',
      id: task.conversationId,
      title: task.title,
      subtitle: task.purpose === 'personal' ? 'Bot' : 'Earlier task',
      ...(task.purpose === 'personal' ? { appearance: appearanceOf(task) } : {}),
      archivedAt: task.archivedAt ?? task.updatedAt,
      folderMissing: false,
    })),
  ].sort(
    (left, right) =>
      (right.archivedAt ?? 0) - (left.archivedAt ?? 0) ||
      left.key.localeCompare(right.key),
  );
}
