/**
 * Markdown text transforms.
 *
 * Pure string operations over `{ text, from, to }`. There is no second document
 * model and no hidden state: these edit the same raw markdown a person would
 * type, which is why the file on disk stays readable by anything.
 *
 * They live beside the editor rather than beside the plan because both the
 * toolbar and the editor's own keymap need them, and a shortcut that formats
 * differently from the button it advertises would be worse than no shortcut.
 */

export interface TextRange {
  text: string;
  from: number;
  to: number;
}

/** Inline marks wrap a selection; toggling removes the wrap when already there. */
export type InlineMark = '**' | '*' | '~~' | '`';

/** Line prefixes are exclusive within their family: a line has one or none. */
export type LinePrefix = '# ' | '## ' | '### ' | '- ' | '1. ' | '- [ ] ' | '> ';

const ORDERED_ITEM = /^(\s*)\d+\.\s+/;
const PREFIX_FAMILY = /^(\s*)(#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+|>\s+)?/;

/** Expand a caret to the whole word beneath it, so B with no selection works. */
function expandToWord({ text, from, to }: TextRange): { from: number; to: number } {
  if (from !== to) return { from, to };
  const isWord = (character: string | undefined): boolean => !!character && /[\w'-]/.test(character);
  let start = from;
  let end = to;
  while (start > 0 && isWord(text[start - 1])) start -= 1;
  while (end < text.length && isWord(text[end])) end += 1;
  return { from: start, to: end };
}

/**
 * Wrap or unwrap the selection in an inline mark. Idempotent: applying the same
 * mark twice returns the original text and selection.
 */
export function toggleInlineMark(range: TextRange, mark: InlineMark): TextRange {
  const { text } = range;
  const { from, to } = expandToWord(range);
  const width = mark.length;
  const selected = text.slice(from, to);

  // Marks inside the selection, e.g. the user selected `**bold**` itself.
  if (selected.length >= width * 2 && selected.startsWith(mark) && selected.endsWith(mark)) {
    const stripped = selected.slice(width, selected.length - width);
    return { text: text.slice(0, from) + stripped + text.slice(to), from, to: from + stripped.length };
  }
  // Marks outside the selection, e.g. the caret sits within **bold**.
  if (text.slice(from - width, from) === mark && text.slice(to, to + width) === mark) {
    return {
      text: text.slice(0, from - width) + selected + text.slice(to + width),
      from: from - width,
      to: to - width,
    };
  }
  return {
    text: text.slice(0, from) + mark + selected + mark + text.slice(to),
    from: from + width,
    to: to + width,
  };
}

/** Start and end offsets of every line the range touches. */
function touchedLines(text: string, from: number, to: number): Array<{ start: number; end: number }> {
  const lines: Array<{ start: number; end: number }> = [];
  let start = text.lastIndexOf('\n', Math.max(0, from - 1)) + 1;
  while (start <= to) {
    const newline = text.indexOf('\n', start);
    const end = newline === -1 ? text.length : newline;
    lines.push({ start, end });
    if (newline === -1) break;
    start = newline + 1;
  }
  return lines.length > 0 ? lines : [{ start: 0, end: text.length }];
}

/**
 * Apply a line prefix to every touched line, or strip it when every touched
 * line already has it. Prefixes replace each other, so H2 on an H1 line is one
 * action rather than two.
 */
export function toggleLinePrefix(range: TextRange, prefix: LinePrefix): TextRange {
  const { text, from, to } = range;
  const lines = touchedLines(text, from, to);
  const currentOf = (line: string): string => line.match(PREFIX_FAMILY)?.[2] ?? '';
  const matches = (line: string): boolean => {
    const current = currentOf(line);
    if (!current) return false;
    if (prefix === '1. ') return ORDERED_ITEM.test(line);
    if (prefix === '- [ ] ') return /^\s*[-*+]\s+\[[ xX]\]\s+/.test(line);
    if (prefix === '- ') return /^\s*[-*+]\s+/.test(line) && !/^\s*[-*+]\s+\[[ xX]\]\s+/.test(line);
    return current.trimEnd() === prefix.trimEnd();
  };

  const first = lines[0]!;
  const removing = lines.every(({ start, end }) => matches(text.slice(start, end)));
  let result = '';
  let cursor = 0;
  let delta = 0;
  let ordinal = 1;

  for (const { start, end } of lines) {
    const line = text.slice(start, end);
    const indent = line.match(PREFIX_FAMILY)?.[1] ?? '';
    const current = currentOf(line);
    const body = line.slice(indent.length + current.length);
    const applied = prefix === '1. ' ? `${ordinal}. ` : prefix;
    const next = removing ? indent + body : indent + applied + body;
    result += text.slice(cursor, start) + next;
    cursor = end;
    delta += next.length - line.length;
    ordinal += 1;
  }
  result += text.slice(cursor);

  const firstPrefix = currentOf(text.slice(first.start, first.end)).length;
  const firstDelta = removing
    ? -firstPrefix
    : (prefix === '1. ' ? '1. '.length : prefix.length) - firstPrefix;
  return {
    text: result,
    from: Math.max(first.start, from + firstDelta),
    to: Math.max(first.start, to + delta),
  };
}

/** Wrap the selection as a markdown link, leaving the caret in the URL slot. */
export function insertLink(range: TextRange): TextRange {
  const { text } = range;
  const { from, to } = expandToWord(range);
  const label = text.slice(from, to);
  const next = `[${label}]()`;
  return {
    text: text.slice(0, from) + next + text.slice(to),
    from: from + next.length - 1,
    to: from + next.length - 1,
  };
}
