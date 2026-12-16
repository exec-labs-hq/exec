import { MAX_MOTION_DOM_DEPTH } from './types.js';

export type MotionImportReason = 'scene_count' | 'unsupported' | 'missing' | 'invalid';

export class MotionImportError extends Error {
  readonly reason: MotionImportReason;

  constructor(reason: MotionImportReason, message: string) {
    super(message);
    this.name = 'MotionImportError';
    this.reason = reason;
  }
}

export function isMotionImportError(error: unknown): error is MotionImportError {
  if (error instanceof MotionImportError) return true;
  if (!error || typeof error !== 'object') return false;
  return (
    'name' in error &&
    error.name === 'MotionImportError' &&
    'reason' in error &&
    typeof error.reason === 'string'
  );
}

export const RESERVED_PARAM_KEYS: Readonly<Record<string, boolean>> = {
  ['__proto__']: true,
  constructor: true,
  prototype: true,
};

const PARAM_KEY_FORMAT_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const VOID_TAGS: Readonly<Record<string, true>> = {
  area: true, base: true, br: true, col: true, embed: true, hr: true, img: true, input: true,
  link: true, meta: true, param: true, source: true, track: true, wbr: true, frame: true,
};

export function isSafeParamKey(key: string): boolean {
  return PARAM_KEY_FORMAT_RE.test(key) && !Object.hasOwn(RESERVED_PARAM_KEYS, key);
}

export function sanitizeDisplayName(raw: string, fallback = 'Motion'): string {
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 32 || code === 127) continue;
    cleaned += raw[i]!;
  }
  const trimmed = cleaned.replace(/\s+/g, ' ').trim().slice(0, 128);
  return trimmed || fallback;
}

/**
 * Shared HTML motion URL-style relative path decoder and containment validator.
 * Decodes percent-encoding once at the format boundary, then rejects traversal,
 * control characters, queries/hashes, schemes, and hidden dot-segments.
 */
export function normalizeMotionLocalPath(
  raw: string | null,
  label: string,
  prefix = 'Motion import',
): string {
  const value = (raw ?? '').trim();
  if (!value) {
    throw new MotionImportError('invalid', `${prefix}: ${label} is empty.`);
  }
  if (SCHEME_RE.test(value) || value.startsWith('//')) {
    throw new MotionImportError('unsupported', `${prefix}: ${label} "${value}" must be a local file, not a URL.`);
  }
  if (/[?#]/.test(value)) {
    throw new MotionImportError('invalid', `${prefix}: ${label} "${value}" must not have a query or hash.`);
  }
  if (value.includes('\\')) {
    throw new MotionImportError('invalid', `${prefix}: ${label} "${value}" has unsupported characters.`);
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    throw new MotionImportError('invalid', `${prefix}: ${label} "${value}" is not a valid path.`);
  }
  if (
    decoded.length > 240 ||
    /[\\?#:]/.test(decoded) ||
    [...decoded].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
  ) {
    throw new MotionImportError('invalid', `${prefix}: ${label} "${value}" has unsupported characters.`);
  }
  if (decoded.startsWith('/')) {
    throw new MotionImportError('invalid', `${prefix}: ${label} "${value}" must be relative to the project folder.`);
  }
  const parts: string[] = [];
  for (const part of decoded.split('/')) {
    if (part === '..') {
      throw new MotionImportError('invalid', `${prefix}: ${label} "${value}" must stay inside the project folder.`);
    }
    if (part === '' || part === '.') continue;
    if (part.startsWith('.')) {
      throw new MotionImportError('invalid', `${prefix}: ${label} "${value}" cannot reference hidden files.`);
    }
    parts.push(part);
  }
  if (parts.length === 0) {
    throw new MotionImportError('invalid', `${prefix}: ${label} "${value}" does not name a file.`);
  }
  return parts.join('/');
}

/** Strips CSS block comments while preserving quoted strings and line numbers. */
export function stripCssComments(css: string): string {
  let out = '';
  let i = 0;
  let quote = '';
  while (i < css.length) {
    const ch = css[i]!;
    const next = css[i + 1];
    if (quote) {
      if (ch === '\\' && i + 1 < css.length) {
        out += css.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < css.length && !(css[i] === '*' && css[i + 1] === '/')) {
        out += css[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < css.length) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Replaces CSS `url(...)` tokens outside CSS comments while preserving comments and strings. */
export function replaceCssUrlsOutsideComments(
  css: string,
  replacer: (full: string, quote: string, url: string) => string,
): string {
  let out = '';
  let i = 0;
  let quote = '';
  while (i < css.length) {
    const ch = css[i]!;
    const next = css[i + 1];
    if (quote) {
      if (ch === '\\' && i + 1 < css.length) {
        out += css.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < css.length && !(css[i] === '*' && css[i + 1] === '/')) i += 1;
      if (i < css.length) i += 2;
      out += css.slice(start, i);
      continue;
    }
    if (
      (ch === 'u' || ch === 'U') &&
      (i === 0 || !/[A-Za-z0-9_-]/.test(css[i - 1]!)) &&
      css.slice(i, i + 4).toLowerCase() === 'url('
    ) {
      let j = i + 4;
      while (j < css.length && /\s/.test(css[j]!)) j += 1;
      const q = css[j] === '"' || css[j] === "'" ? css[j]! : '';
      if (q) j += 1;
      const valStart = j;
      while (j < css.length && css[j] !== "'" && css[j] !== '"' && css[j] !== ')') j += 1;
      const valEnd = j;
      if (q) {
        if (css[j] === q) {
          j += 1;
          while (j < css.length && /\s/.test(css[j]!)) j += 1;
          if (css[j] === ')') {
            const full = css.slice(i, j + 1);
            out += replacer(full, q, css.slice(valStart, valEnd));
            i = j + 1;
            continue;
          }
        }
      } else if (css[j] === ')') {
        const full = css.slice(i, j + 1);
        out += replacer(full, '', css.slice(valStart, valEnd));
        i = j + 1;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function escapeAttrValue(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeTextNode(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export interface DomLikeNode {
  nodeType: number;
  nodeValue?: string | null;
  tagName?: string;
  localName?: string;
  attributes?: ArrayLike<{ name: string; value: string }>;
  childNodes?: ArrayLike<DomLikeNode>;
}

export interface DomLikeElement extends DomLikeNode {
  tagName: string;
  localName: string;
  textContent: string | null;
  parentNode: DomLikeNode | null;
  children: ArrayLike<DomLikeElement>;
  attributes: ArrayLike<{ name: string; value: string }>;
  classList: { contains: (token: string) => boolean };
  getAttribute: (name: string) => string | null;
  hasAttribute: (name: string) => boolean;
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  querySelector: (selector: string) => DomLikeElement | null;
  querySelectorAll: (selector: string) => ArrayLike<DomLikeElement>;
  contains: (other: DomLikeNode) => boolean;
  remove: () => void;
}

export interface DomLikeDocument {
  documentElement: DomLikeElement;
  body: DomLikeElement;
  querySelector: (selector: string) => DomLikeElement | null;
  querySelectorAll: (selector: string) => ArrayLike<DomLikeElement>;
}
function serializeNode(node: DomLikeNode, depth: number): string {
  if (depth > MAX_MOTION_DOM_DEPTH + 4) {
    throw new MotionImportError('invalid', 'Motion import: DOM nesting depth exceeds limit.');
  }
  if (node.nodeType === 8) return ''; // Drop HTML comment nodes
  if (node.nodeType === 3) return escapeTextNode(node.nodeValue ?? '');
  if (node.nodeType !== 1) return '';
  const tag = String(node.localName ?? node.tagName ?? 'div');
  const lower = tag.toLowerCase();
  const attrs = node.attributes ? Array.from(node.attributes) : [];
  const attrStr = attrs
    .map((a) => ` ${a.name}="${escapeAttrValue(String(a.value ?? ''))}"`)
    .join('');
  if (Object.hasOwn(VOID_TAGS, lower)) {
    return `<${lower}${attrStr}>`;
  }
  const children = node.childNodes ? Array.from(node.childNodes) : [];
  const inner = children.map((child) => serializeNode(child, depth + 1)).join('');
  return `<${tag}${attrStr}>${inner}</${tag}>`;
}

export function serializeSafeChildNodes(root: DomLikeNode): string {
  const children = root.childNodes ? Array.from(root.childNodes) : [];
  return children.map((child) => serializeNode(child, 1)).join('');
}
