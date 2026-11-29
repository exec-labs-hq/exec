import {
  formatHostDisplayPath,
  isRemoteQualifiedPath,
} from '../../../platform/tauri/hosts.js';
import type { ProjectSummary } from './types.js';

export const UNNAMED_PROJECT = 'Unnamed project';

export interface ProjectLabel {
  label: string;
  /** Stable secondary detail, present only when the label alone is ambiguous. */
  detail: string | null;
}

const OPAQUE_PROJECT_ID = /^proj_([0-9a-f]+)$/i;
const REMOTE_ID_PREFIX = /^ssh_[0-9a-f]{16}(?:__|~|::)/;
const MAX_DETAIL_LENGTH = 32;
function isUnnamed(name: string): boolean {
  return name === '' || name === UNNAMED_PROJECT;
}

export function projectDisplayPath(projectId: string | null | undefined): string | null {
  if (!projectId) return null;
  if (isRemoteQualifiedPath(projectId)) return formatHostDisplayPath(projectId);
  return projectId.replace(REMOTE_ID_PREFIX, '');
}

/**
 * A short, stable hint derived only from the project ID, never an invented name.
 * Opaque IDs show their first hex digits; path-like IDs show clean display paths.
 */
export function projectIdDetail(projectId: string): string {
  const clean = projectDisplayPath(projectId) ?? projectId;
  const opaque = OPAQUE_PROJECT_ID.exec(clean);
  if (opaque) return `ID ${opaque[1]!.slice(0, 8)}`;
  if (isRemoteQualifiedPath(projectId)) {
    if (clean.length <= MAX_DETAIL_LENGTH) return clean;
    const tail = clean.split('/').filter(Boolean).slice(-2).join('/');
    return tail || clean;
  }
  if (clean.startsWith('/')) {
    const tail = clean.split('/').filter(Boolean).slice(-2).join('/');
    if (tail) return tail;
  }
  return clean.length > MAX_DETAIL_LENGTH
    ? `...${clean.slice(-(MAX_DETAIL_LENGTH - 3))}`
    : clean;
}

/** Labels for a project list, adding a detail wherever two choices would read the same. */
export function projectLabels(projects: readonly ProjectSummary[]): Map<string, ProjectLabel> {
  const names = projects.map((project) => {
    const name = project.display_name.trim();
    return isUnnamed(name) ? UNNAMED_PROJECT : name;
  });
  const frequency = new Map<string, number>();
  for (const name of names) {
    const key = name.toLocaleLowerCase();
    frequency.set(key, (frequency.get(key) ?? 0) + 1);
  }
  return new Map(projects.map((project, index) => {
    const label = names[index]!;
    const ambiguous = label === UNNAMED_PROJECT || (frequency.get(label.toLocaleLowerCase()) ?? 0) > 1;
    return [project.project_id, { label, detail: ambiguous ? projectIdDetail(project.project_id) : null }];
  }));
}

/** One-line text for headings and accessible names. */
export function projectLabelText({ label, detail }: ProjectLabel): string {
  return detail ? `${label}, ${detail}` : label;
}

/** Display text for one project ID within the given list, or null when it is not listed. */
export function projectDisplayText(projects: readonly ProjectSummary[], projectId: string | null | undefined): string | null {
  if (!projectId) return null;
  const label = projectLabels(projects).get(projectId);
  return label ? projectLabelText(label) : null;
}

/**
 * The project's name alone, for a token on a row. Two projects can share a name; the row
 * stays honest about that by showing the name, not by inventing an ID people never see.
 */
export function projectNameOf(projects: readonly ProjectSummary[], projectId: string | null | undefined): string | null {
  if (!projectId) return null;
  return projectLabels(projects).get(projectId)?.label ?? null;
}
