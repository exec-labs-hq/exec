import type { IconType } from '@astryxdesign/core/Icon';
import {
  BoldGlyph,
  BulletListGlyph,
  Heading1Glyph,
  Heading2Glyph,
  InlineCodeGlyph,
  ItalicGlyph,
  LinkGlyph,
  OrderedListGlyph,
  QuoteGlyph,
  StrikethroughGlyph,
  TableGlyph,
  TaskListGlyph,
} from '../../../../components/icons/index.js';
import {
  insertLink,
  toggleInlineMark,
  toggleLinePrefix,
  type TextRange,
} from '../canvas/toolbar-port.js';

/** Reading the document, or working on its Markdown. */
export type DocumentMode = 'preview' | 'developer';

/** A document the person names and saves themselves. */
export interface DocumentFile {
  /** Null until the first save creates it. */
  path: string | null;
  title: string;
  dirty: boolean;
  saving: boolean;
  saveError: string | null;
  onSave: (title: string) => void;
}

export interface FormatControl {
  id: string;
  label: string;
  glyph: IconType;
  shortcut?: string;
  transform: (range: TextRange) => TextRange;
}

export function documentTitleParts(title: string): { stem: string; extension: string } {
  const match = title.match(/^(.*?)(\.md)$/i);
  return match
    ? { stem: match[1] ?? title, extension: match[2] ?? '' }
    : { stem: title, extension: '.md' };
}

export function documentShortcut(key: string): string {
  return `${typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform) ? '⌘' : 'Ctrl+'}${key}`;
}

/** Mirrors native validation for immediate feedback. Rust remains authoritative. */
export function markdownTitleCanSave(value: string): boolean {
  const trimmed = value.trim();
  return value === trimmed
    && trimmed.length > 0
    && trimmed.length <= 156
    && !trimmed.startsWith('.')
    && !trimmed.endsWith('.')
    && !trimmed.includes('/')
    && !trimmed.includes('\\')
    && ![...trimmed].some((character) => character <= '\u001F' || '<>:*?|"'.includes(character));
}

export const INLINE_CONTROLS: readonly FormatControl[] = [
  { id: 'bold', label: 'Bold', glyph: BoldGlyph, shortcut: documentShortcut('B'), transform: (range) => toggleInlineMark(range, '**') },
  { id: 'italic', label: 'Italic', glyph: ItalicGlyph, shortcut: documentShortcut('I'), transform: (range) => toggleInlineMark(range, '*') },
  { id: 'strike', label: 'Strikethrough', glyph: StrikethroughGlyph, transform: (range) => toggleInlineMark(range, '~~') },
  { id: 'code', label: 'Inline code', glyph: InlineCodeGlyph, transform: (range) => toggleInlineMark(range, '`') },
  { id: 'link', label: 'Link', glyph: LinkGlyph, shortcut: documentShortcut('K'), transform: insertLink },
];

export const BLOCK_CONTROLS: readonly FormatControl[] = [
  { id: 'heading-1', label: 'Heading 1', glyph: Heading1Glyph, transform: (range) => toggleLinePrefix(range, '# ') },
  { id: 'heading-2', label: 'Heading 2', glyph: Heading2Glyph, transform: (range) => toggleLinePrefix(range, '## ') },
  { id: 'bullet-list', label: 'Bulleted list', glyph: BulletListGlyph, transform: (range) => toggleLinePrefix(range, '- ') },
  { id: 'ordered-list', label: 'Numbered list', glyph: OrderedListGlyph, transform: (range) => toggleLinePrefix(range, '1. ') },
  { id: 'task-list', label: 'Task list', glyph: TaskListGlyph, transform: (range) => toggleLinePrefix(range, '- [ ] ') },
  { id: 'quote', label: 'Quote', glyph: QuoteGlyph, transform: (range) => toggleLinePrefix(range, '> ') },
];

function insertTable(range: TextRange): TextRange {
  const before = range.text.slice(0, range.from);
  const after = range.text.slice(range.to);
  const leadingSpace = before.length === 0 || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const trailingSpace = after.length === 0 || after.startsWith('\n') ? '' : '\n';
  const table = '| Column | Column |\n| --- | --- |\n|  |  |';
  const from = range.from + leadingSpace.length + 2;
  return { text: `${before}${leadingSpace}${table}${trailingSpace}${after}`, from, to: from };
}

export const TABLE_CONTROL: FormatControl = { id: 'table', label: 'Insert table', glyph: TableGlyph, transform: insertTable };
export const OVERFLOW_CONTROLS: readonly FormatControl[] = [
  INLINE_CONTROLS[2],
  INLINE_CONTROLS[3],
  ...BLOCK_CONTROLS,
  TABLE_CONTROL,
].filter((control): control is FormatControl => control !== undefined);
