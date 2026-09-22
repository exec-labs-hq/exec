export type WorkspaceLinkTarget =
  | { kind: 'external'; href: string }
  | { kind: 'workspace-file'; relativePath: string }
  | { kind: 'plain' };

/** True only for absolute web URLs that Exec can hand to the system browser. */
export function isExternalHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.length > 0;
  } catch {
    return false;
  }
}

/** Classify untrusted Markdown destinations without constructing a machine path. */
export function classifyWorkspaceLink(value: string): WorkspaceLinkTarget {
  const href = value.trim();
  if (isExternalHttpUrl(href)) return { kind: 'external', href };
  const relativePath = workspaceRelativePath(href);
  return relativePath ? { kind: 'workspace-file', relativePath } : { kind: 'plain' };
}

function workspaceRelativePath(value: string): string | null {
  const normalized = value.startsWith('./') ? value.slice(2) : value;
  if (
    normalized.length === 0
    || normalized.startsWith('/')
    || normalized.includes('\\')
    || normalized.includes('\0')
    || normalized.includes('?')
    || normalized.includes('#')
    || /^[a-z][a-z0-9+.-]*:/i.test(normalized)
  ) return null;
  const segments = normalized.split('/');
  return segments.every((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
    ? normalized
    : null;
}
