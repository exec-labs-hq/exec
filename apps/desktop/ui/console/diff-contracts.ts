import type { ChangeEntry } from './workspace-model.js';

/** A rename compares the old tree identity with the current working-tree path. */
export function originalPathForChange(change: ChangeEntry): string {
  return change.previousPath ?? change.path;
}

/**
 * Monaco caches models by URI.
 * Give each file and each diff side a separate stable identity so switching
 * files or render modes cannot reuse another file's text model.
 */
export function diffModelUris(
  worktreePath: string,
  relativePath: string,
): { original: string; modified: string } {
  const identity = encodeURIComponent(`${worktreePath}/${relativePath}`);
  return {
    original: `exec-diff://original/${identity}`,
    modified: `exec-diff://modified/${identity}`,
  };
}

export interface DiffBreadcrumb {
  directories: string[];
  fileName: string;
  fileType: string | null;
}

/** Normalize a repository-relative path for the diff editor breadcrumb. */
export function diffBreadcrumb(relativePath: string): DiffBreadcrumb {
  const segments = relativePath.replaceAll('\\', '/').split('/').filter(Boolean);
  const fileName = segments.pop() ?? relativePath;
  const extension = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.') + 1) : '';
  const fileType = /^[a-z0-9]{1,4}$/i.test(extension) ? extension.toUpperCase() : null;

  return { directories: segments, fileName, fileType };
}
