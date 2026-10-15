import { GFM, parser } from '@lezer/markdown';
import { EditorState } from '@codemirror/state';

import {
  deriveStructure,
  EMPTY_STRUCTURE,
  type CanvasStructure,
} from '../../canvas/public.js';

const markdown = parser.configure(GFM);

/** Syntax that is structural once its parent has been rendered. */
export const MARKS = new Set([
  'HeaderMark',
  'EmphasisMark',
  'StrikethroughMark',
  'CodeMark',
  'QuoteMark',
  'ListMark',
  'LinkMark',
  'TaskMarker',
  'CodeInfo',
  'URL',
  'Comment',
]);

/** Derives editor-compatible outline addresses without mounting an editor. */
export function markdownStructure(content: string): CanvasStructure {
  if (content.length === 0) return EMPTY_STRUCTURE;
  return deriveStructure(EditorState.create({ doc: content }), markdown.parse(content));
}

export function markdownTree(content: string) {
  return markdown.parse(content).topNode;
}

/** Only these schemes are ever passed to the operating system. */
export function safeMarkdownHref(url: string): string | null {
  const trimmed = url.trim().replace(/^<|>$/g, '');
  return /^(https?|mailto):/i.test(trimmed) ? trimmed : null;
}
