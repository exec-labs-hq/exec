/**
 * Monaco caches models by URI.
 * Give each file and each diff side a separate stable identity so switching
 * files or render modes cannot reuse another file's text model.
 */
export function diffModelUris(
  worktreePath: string,
  relativePath: string,
): { original: string; modified: string } {
  // Monaco decodes URI escapes before TypeScript normalizes paths. A decoded leading slash
  // produces `original//...`, so the worker cannot look up its own model. Keep identity opaque.
  const identity = Array.from(new TextEncoder().encode(`${worktreePath}/${relativePath}`),
    (byte) => byte.toString(16).padStart(2, '0')).join('');
  const extension = relativePath.match(/(\.[a-z\d]+)$/i)?.[1] ?? '';
  return {
    original: `exec-diff://original/${identity}${extension}`,
    modified: `exec-diff://modified/${identity}${extension}`,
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
