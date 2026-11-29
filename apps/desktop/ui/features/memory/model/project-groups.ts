import { formatHostDisplayPath } from '../../../platform/tauri/hosts.js';
import { noteLocation } from './note-location.js';
import { UNNAMED_PROJECT } from './project-labels.js';
import type { ProjectSummary } from './types.js';

export interface ProjectScopedItem {
  projectId: string | null | undefined;
  path?: string | null;
}

export interface MemoryProjectGroup<T> {
  projectId: string | null;
  name: string;
  items: T[];
}

const ACROSS_PROJECTS = 'Across projects';

function cleanDisplayName(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed && trimmed !== UNNAMED_PROJECT ? trimmed : null;
}

function pathFolderName(value: string | null | undefined): string | null {
  if (!value || !value.startsWith('/')) return null;
  const clean = formatHostDisplayPath(value);
  return clean.split('/').filter(Boolean).pop() ?? null;
}

/** Resolves a project ID to its clean project name without appending opaque IDs. */
export function memoryProjectNamer(
  projects: readonly ProjectSummary[],
  activeProjectId?: string | null,
  activeProjectName?: string | null,
): (projectId: string | null, path?: string | null) => string {
  const byId = new Map<string, string>();
  for (const project of projects) {
    const name = cleanDisplayName(project.display_name);
    if (!name) continue;
    byId.set(project.project_id, name);
    for (const alias of project.scope_aliases ?? []) {
      if (!byId.has(alias)) byId.set(alias, name);
    }
  }
  const activeName = cleanDisplayName(activeProjectName);
  if (activeProjectId && activeName && !byId.has(activeProjectId)) {
    byId.set(activeProjectId, activeName);
  }
  return (projectId, path) => {
    if (projectId === null) return ACROSS_PROJECTS;
    return (
      byId.get(projectId) ??
      noteLocation(path)?.checkout ??
      pathFolderName(projectId) ??
      UNNAMED_PROJECT
    );
  };
}

/** Groups memory records by project, merging scopes that belong to the same project name. */
export function groupByMemoryProject<T extends ProjectScopedItem>(
  items: readonly T[],
  projects: readonly ProjectSummary[],
  activeProjectId?: string | null,
  activeProjectName?: string | null,
): MemoryProjectGroup<T>[] {
  const nameOf = memoryProjectNamer(projects, activeProjectId, activeProjectName);
  const groups = new Map<string, MemoryProjectGroup<T>>();
  for (const item of items) {
    const projectId = item.projectId ?? null;
    const name = nameOf(projectId, item.path);
    const key = projectId === null ? 'global' : `project:${name.toLocaleLowerCase()}`;
    const existing = groups.get(key);
    if (existing) {
      existing.items.push(item);
    } else {
      groups.set(key, { projectId, name, items: [item] });
    }
  }
  return [...groups.entries()].map(([, group]) => group);
}
