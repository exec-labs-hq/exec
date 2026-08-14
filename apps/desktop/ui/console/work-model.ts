import type { WorkWorkspacePage } from '../shared/ipc.js';

export interface WorkRepository {
  id: string;
  name: string;
  category: string;
  updatedAt: number;
  contextCount: number;
}

export interface WorkTask {
  id: string;
  title: string;
  updatedAt: number;
  repositoryId?: string | null;
  scopeId: string;
  harnessDisplayName: string | null;
  modelDisplayName: string | null;
  state: string;
}

export interface WorkState {
  inboxScopeId: string | null;
  repositories: WorkRepository[];
  tasks: WorkTask[];
  nextCursor: string | null;
}

export const WORK_REPOSITORY_SUGGESTIONS = [
  { label: 'Learning' },
  { label: 'Research' },
  { label: 'Planning' },
  { label: 'Work' },
  { label: 'Personal' },
  { label: 'Writing' },
] as const;

export function emptyWorkState(): WorkState {
  return {
    inboxScopeId: null,
    repositories: [],
    tasks: [],
    nextCursor: null,
  };
}

export function workStateFromPage(page: WorkWorkspacePage): WorkState {
  return {
    inboxScopeId: page.inboxScopeId,
    repositories: page.projects.map((project) => ({
      id: project.id,
      name: project.name,
      category: project.category,
      updatedAt: project.updatedAt,
      contextCount: project.contextCount,
    })),
    tasks: [
      ...page.projects.flatMap((project) => project.recentTasks.map((task) => ({
        id: task.conversationId,
        title: task.title,
        updatedAt: task.updatedAt,
        repositoryId: project.id,
        scopeId: task.scopeId,
        harnessDisplayName: task.harnessDisplayName,
        modelDisplayName: task.modelDisplayName,
        state: task.state,
      }))),
      ...page.standaloneTasks.map((task) => ({
        id: task.conversationId,
        title: task.title,
        updatedAt: task.updatedAt,
        repositoryId: null,
        scopeId: task.scopeId,
        harnessDisplayName: task.harnessDisplayName,
        modelDisplayName: task.modelDisplayName,
        state: task.state,
      })),
    ],
    nextCursor: page.nextCursor,
  };
}

export function mergeWorkStatePage(current: WorkState, page: WorkWorkspacePage): WorkState {
  const next = workStateFromPage(page);
  const repositories = new Map(current.repositories.map((project) => [project.id, project]));
  for (const project of next.repositories) repositories.set(project.id, project);
  const tasks = new Map(current.tasks.map((task) => [task.id, task]));
  for (const task of next.tasks) tasks.set(task.id, task);
  return {
    inboxScopeId: page.inboxScopeId,
    repositories: [...repositories.values()],
    tasks: [...tasks.values()],
    nextCursor: page.nextCursor,
  };
}

export function workTargetKey(kind: 'repository' | 'task', id: string): string {
  return `${kind}:${id}`;
}
