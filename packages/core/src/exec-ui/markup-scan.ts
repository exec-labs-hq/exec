import { parseExpression } from './expression-parse.js';
import type { Attr, Diagnostic } from './types.js';

const MAX_ATTRS = 24;
const NAME_START = /[A-Za-z]/;
const TAG_NAME = /[A-Za-z][\w-]*/y;
const ATTR_NAME = /[A-Za-z_][\w-]*/y;
const BARE_VALUE = /[^\s>]+?(?=\s|\/?>|$)/y;

/** Matches a sticky pattern at one index without copying the rest of the source. */
function matchAt(pattern: RegExp, src: string, index: number): string | null {
  pattern.lastIndex = index;
  return pattern.exec(src)?.[0] ?? null;
}

/** Index of the `}` closing the `{` at `start`, or -1 when the source ends first. Quoted text may hold braces. */
export function scanBraced(src: string, start: number): number {
  let depth = 0;
  for (let i = start; i < src.length; i += 1) {
    const c = src.charAt(i);
    if (c === '"' || c === "'") {
      i += 1;
      while (i < src.length && src.charAt(i) !== c) i += src.charAt(i) === '\\' ? 2 : 1;
    } else if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export type TagScan =
  | { kind: 'tag'; end: number; name: string; attrs: Attr[]; selfClosing: boolean }
  | { kind: 'incomplete' }
  | { kind: 'text' };

export const startsTag = (src: string, i: number): boolean => src.charAt(i) === '<' && NAME_START.test(src.charAt(i + 1));
export const startsCloseTag = (src: string, i: number): boolean => src.startsWith('</', i) && NAME_START.test(src.charAt(i + 2));

function skipSpace(src: string, from: number): number {
  let i = from;
  while (i < src.length && /\s/.test(src.charAt(i))) i += 1;
  return i;
}

function attributeValue(src: string, from: number, report: (d: Diagnostic) => void, name: string): { attr: Attr | null; end: number } | null {
  const c = src.charAt(from);
  if (c === '"' || c === "'") {
    let i = from + 1;
    while (i < src.length && src.charAt(i) !== c) i += src.charAt(i) === '\\' ? 2 : 1;
    if (i >= src.length) return null;
    return { attr: { name, value: { kind: 'str', value: src.slice(from + 1, i).replace(/\\(["'\\])/g, '$1') } }, end: i + 1 };
  }
  const braced = c === '{';
  const end = braced ? scanBraced(src, from) : -1;
  if (braced && end < 0) return null;
  // Unquoted values such as min=1 are read as expressions, up to the next space or tag end.
  const raw = braced ? src.slice(from + 1, end) : matchAt(BARE_VALUE, src, from) ?? '';
  const next = braced ? end + 1 : from + raw.length;
  if (!braced && from + raw.length >= src.length) return null;
  try {
    return { attr: { name, value: { kind: 'expr', expr: parseExpression(raw) } }, end: next };
  } catch {
    report({ message: `Invalid value for ${name}` });
    return { attr: null, end: next };
  }
}

/** Reads the opening tag at `start`. A tag cut off by the end of the source is `incomplete` and gets dropped. */
export function scanTag(src: string, start: number, report: (d: Diagnostic) => void): TagScan {
  const tagName = matchAt(TAG_NAME, src, start + 1);
  if (!tagName) return { kind: 'text' };
  const name = tagName.toLowerCase();
  const attrs: Attr[] = [];
  let i = start + 1 + tagName.length;
  for (;;) {
    i = skipSpace(src, i);
    if (i >= src.length) return { kind: 'incomplete' };
    if (src.startsWith('/>', i)) return { kind: 'tag', end: i + 2, name, attrs, selfClosing: true };
    if (src.charAt(i) === '>') return { kind: 'tag', end: i + 1, name, attrs, selfClosing: false };
    const attrName = matchAt(ATTR_NAME, src, i);
    if (!attrName) return { kind: 'text' };
    i = skipSpace(src, i + attrName.length);
    let attr: Attr | null = attrs.length >= MAX_ATTRS ? null : { name: attrName, value: { kind: 'flag' } };
    if (src.charAt(i) === '=') {
      i = skipSpace(src, i + 1);
      if (i >= src.length) return { kind: 'incomplete' };
      const value = attributeValue(src, i, report, attrName);
      if (!value) return { kind: 'incomplete' };
      attr = attrs.length >= MAX_ATTRS ? null : value.attr;
      i = value.end;
    }
    if (attr) attrs.push(attr);
  }
}
