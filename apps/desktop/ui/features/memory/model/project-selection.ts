/** Safe, local preference encoding for the Memory project switcher. */

const ALL_PROJECTS = 'all';
const PROJECT_PREFIX = 'project:';

/** `undefined` means no valid preference was stored; `null` means All projects. */
export function decodeProjectSelection(raw: string | null): string | null | undefined {
  if (raw === ALL_PROJECTS) return null;
  if (!raw?.startsWith(PROJECT_PREFIX)) return undefined;
  const projectId = raw.slice(PROJECT_PREFIX.length);
  return projectId.length > 0 && projectId.length <= 512 ? projectId : undefined;
}

export function encodeProjectSelection(projectId: string | null): string {
  return projectId === null ? ALL_PROJECTS : `${PROJECT_PREFIX}${projectId}`;
}

/** A remembered choice always wins; otherwise follow the active workspace. */
export function defaultProjectSelection(
  remembered: string | null | undefined,
  activeProjectId: string | null | undefined,
): string | null {
  return remembered === undefined ? activeProjectId ?? null : remembered;
}
