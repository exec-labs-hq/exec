import type { FileNode } from '../../../../entities/workspace/model/files.js';
import { formatHostDisplayPath } from '../../../../entities/ssh-host/public.js';

export interface FileSearchResult {
  path: string;
  name: string;
  relPath: string;
  file: FileNode;
}

export const SEARCH_DEBOUNCE_MS = 160;
export const SEARCH_ENTRY_LIMIT = 3_000;
export const SEARCH_RESULT_LIMIT = 500;

export function relativePath(rootPath: string, path: string): string {
  const normalizedRoot = rootPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const normalizedPath = path.replace(/\\/g, '/');
  return normalizedPath.startsWith(`${normalizedRoot}/`)
    ? normalizedPath.slice(normalizedRoot.length + 1)
    : formatHostDisplayPath(normalizedPath);
}

export function createNameMatcher(
  query: string,
  options: { matchCase: boolean; wholeWord: boolean; useRegex: boolean },
): ((name: string) => boolean) | null {
  if (!query.trim()) return null;
  try {
    let pattern = options.useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (options.wholeWord) pattern = `\\b${pattern}\\b`;
    const re = new RegExp(pattern, options.matchCase ? '' : 'i');
    return (name) => re.test(name);
  } catch {
    return () => false;
  }
}

function globToRegExp(glob: string): RegExp {
  const body = glob.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`${body}$`, 'i');
}

export function createPathMatcher(includeGlobs: string, excludeGlobs: string): (path: string) => boolean {
  const parseGlobs = (value: string): RegExp[] =>
    value.split(',').map((part) => part.trim()).filter(Boolean).map(globToRegExp);
  const includeRes = parseGlobs(includeGlobs);
  const excludeRes = parseGlobs(excludeGlobs);
  return (path) =>
    (includeRes.length === 0 || includeRes.some((re) => re.test(path))) &&
    !excludeRes.some((re) => re.test(path));
}
