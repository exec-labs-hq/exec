import { MAX_PATH_LENGTH } from './contracts.js';
import { isAttachmentPath } from './attachment-state.js';

/** Extracts unique file paths from text and returns the remaining prompt text. */
export function extractPathsFromText(text: string): { paths: string[]; remaining: string } {
  const paths: string[] = [];
  let remaining = text;
  const seen = new Set<string>();
  const quotedRe = /(['"])([^'"]*\/[^'"]*)\1/g;
  let match: RegExpExecArray | null;

  while ((match = quotedRe.exec(text)) !== null) {
    const fullMatch = match[0];
    const candidate = (match[2] ?? '').trim();
    if (!candidate || seen.has(candidate) || !isAttachmentPath(candidate)) continue;
    seen.add(candidate);
    paths.push(candidate);
    remaining = remaining.replace(fullMatch, ' ');
  }

  const unquotedRe = /(?:^|\s)((?:~)?\/[^\s'"]+)/g;
  while ((match = unquotedRe.exec(text)) !== null) {
    const candidate = (match[1] ?? '').trim();
    if (!candidate || seen.has(candidate) || !isAttachmentPath(candidate) || candidate.length <= 1) continue;
    const hasAdditionalSlash = candidate.indexOf('/', 1) !== -1;
    if (!hasAdditionalSlash && !candidate.includes('.')) continue;
    const cleaned = candidate.replace(/[.,;:!?]+$/, '');
    if (!cleaned || seen.has(cleaned) || !isAttachmentPath(cleaned)) {
      if (candidate === cleaned || seen.has(candidate)) continue;
    }
    const effective = cleaned.length > 1 ? cleaned : candidate;
    if (seen.has(effective)) continue;
    seen.add(effective);
    paths.push(effective);
    remaining = remaining.replace(candidate, ' ');
  }

  return { paths, remaining: remaining.replace(/\s+/g, ' ').trim() };
}

/** Pulls native file, plain-text, and file-URI paths from a DOM drop. */
export function extractPathsFromDataTransfer(dataTransfer: DataTransfer): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const pushPath = (raw: string): void => {
    const trimmed = raw.trim().replace(/^file:\/\//, '');
    if (!trimmed || seen.has(trimmed)) return;
    const decoded = (() => {
      try {
        return decodeURI(trimmed);
      } catch {
        return trimmed;
      }
    })();
    const normalized = decoded.replace(/^['"]|['"]$/g, '').trim();
    if (!normalized || seen.has(normalized) || !isAttachmentPath(normalized)) return;
    if (normalized.length > MAX_PATH_LENGTH) return;
    seen.add(normalized);
    paths.push(normalized);
  };
  const addNativeFilePaths = (): void => {
    for (let index = 0; index < dataTransfer.files.length; index += 1) {
      const file = dataTransfer.files[index] as File & { path?: string };
      if (file.path && typeof file.path === 'string' && file.path.trim()) pushPath(file.path);
    }
  };

  if (dataTransfer.files?.length) addNativeFilePaths();
  const plain = dataTransfer.getData('text/plain');
  if (plain?.trim()) {
    const { paths: textPaths } = extractPathsFromText(plain);
    for (const candidate of textPaths) pushPath(candidate);
    const trimmedPlain = plain.trim();
    const singleLine = !trimmedPlain.includes('\n');
    const startsLikePath = trimmedPlain.startsWith('/') || trimmedPlain.startsWith('~/') || trimmedPlain.startsWith('file://');
    if (singleLine && startsLikePath && trimmedPlain.includes('/') && textPaths.length === 0) {
      pushPath(trimmedPlain);
    } else if (singleLine && startsLikePath && trimmedPlain.includes('/') && textPaths.length > 0) {
      const longest = textPaths.reduce((current, candidate) => candidate.length > current.length ? candidate : current, '');
      const unquotedPath = trimmedPlain.replace(/^['"]|['"]$/g, '');
      if (trimmedPlain.length > longest.length + 3 && isAttachmentPath(unquotedPath)) {
        paths.length = 0;
        seen.clear();
        pushPath(trimmedPlain);
        if (dataTransfer.files?.length) addNativeFilePaths();
      }
    }
  }

  const uriList = dataTransfer.getData('text/uri-list');
  if (uriList?.trim()) {
    for (const line of uriList.split('\n').map((item) => item.trim()).filter(Boolean)) {
      if (!line.startsWith('#') && line.startsWith('file://')) pushPath(line);
    }
  }
  return paths;
}
