import { projectIdDetail, projectLabels, projectLabelText, UNNAMED_PROJECT } from './project-labels.js';
import type { ProjectSummary } from './types.js';

export interface ProjectScopedItem {
  projectId: string | null | undefined;
}

export interface MemoryProjectGroup<T> {
  projectId: string | null;
  name: string;
  items: T[];
}

const ACROSS_PROJECTS = 'Across projects';

/** Resolves a project ID to display text without inventing a name for an unknown one. */
export function memoryProjectNamer(projects: readonly ProjectSummary[]): (projectId: string | null) => string {
  const labels = projectLabels(projects);
  return (projectId) => projectId === null
    ? ACROSS_PROJECTS
    : projectLabelText(labels.get(projectId) ?? { label: UNNAMED_PROJECT, detail: projectIdDetail(projectId) });
}

/** Groups all-project views without inventing project names for unknown records. */
export function groupByMemoryProject<T extends ProjectScopedItem>(
  items: readonly T[],
  projects: readonly ProjectSummary[],
): MemoryProjectGroup<T>[] {
  const nameOf = memoryProjectNamer(projects);
  const groups = new Map<string | null, T[]>();
  for (const item of items) {
    const projectId = item.projectId ?? null;
    const group = groups.get(projectId) ?? [];
    group.push(item);
    groups.set(projectId, group);
  }
  return [...groups.entries()].map(([projectId, group]) => ({
    projectId,
    name: nameOf(projectId),
    items: group,
  }));
}
