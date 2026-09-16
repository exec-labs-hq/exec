import { HighlightStyle } from '@codemirror/language';
import { tags } from '@lezer/highlight';

/** Emphasis-only syntax highlighting. Block geometry belongs to decorations. */
export const canvasHighlight = HighlightStyle.define([
  { tag: tags.strong, fontWeight: '650', color: 'var(--color-foreground)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  {
    tag: tags.link,
    color: 'var(--color-primary)',
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
  },
  { tag: tags.url, color: 'var(--color-muted-foreground)' },
  {
    tag: tags.monospace,
    color: 'var(--color-foreground)',
    fontFamily: 'var(--font-mono-family)',
    fontSize: '0.92em',
  },
  { tag: [tags.list, tags.quote], color: 'var(--color-foreground)' },
  { tag: tags.comment, color: 'var(--color-muted-foreground)' },
  {
    tag: [tags.meta, tags.processingInstruction],
    color: 'var(--color-muted-foreground)',
    opacity: '0.5',
  },
]);
