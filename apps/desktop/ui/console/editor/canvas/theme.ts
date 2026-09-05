/**
 * Tokens-only CodeMirror 6 theme for the Plan Canvas.
 *
 * Every value here is a design-system custom property, never a raw hex, rgba,
 * shadow, or radius literal, so the canvas tracks the palette with zero edits.
 *
 * Two things in this file are load-bearing and were previously wrong:
 *
 * 1. `EditorView.theme` takes a `{ dark }` flag. Without it CodeMirror assumes
 *    a light editor and applies its light base theme underneath ours, whose
 *    `.cm-gutters` and `.cm-panels` paint near-white chrome. Tokens on top do
 *    not help, because the base theme styles selectors we never mention. The
 *    flag is therefore bound to the live app theme, not hardcoded.
 * 2. Vertical rhythm comes from line decorations (`blockLayout`), not from
 *    line-height. Inflating a heading's line box moves the caret off the
 *    glyphs and makes the line hard to click into. Space between blocks is
 *    margin; the line box stays the size of the text.
 */
import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import type { Extension } from '@codemirror/state';

/**
 * The document measure. Prose is capped here while a block may break out to
 * `BLOCK_LANE_WIDTH`, so a diagram can be wide without prose becoming a wall.
 */
export const PROSE_WIDTH = 680;

/** The widest a block widget may grow, centred on the same axis as prose. */
export const BLOCK_LANE_WIDTH = 960;

/** Half the breakout, applied as a symmetric negative margin. */
const BREAKOUT = (BLOCK_LANE_WIDTH - PROSE_WIDTH) / 2;

const chrome = {
  '&': {
    color: 'var(--color-foreground)',
    backgroundColor: 'transparent',
    // A document measure, not a code column. Every heading scales from this.
    fontSize: '15px',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: '1.62',
    // The page owns scrolling. A scroller inside a scroller gives the canvas a
    // second scrollbar and breaks the docked composer's measured clearance.
    overflow: 'visible',
  },
  '.cm-content': {
    padding: '0',
    caretColor: 'var(--color-foreground)',
    maxWidth: `${PROSE_WIDTH}px`,
    margin: '0 auto',
  },
  '.cm-line': { padding: '0' },
  // The document opens flush with its inset; the inset is the page's to set.
  '.cm-content > .cm-line:first-child': { marginTop: '0' },

  // --- vertical rhythm ------------------------------------------------------
  // Sizes and weights live on the line, so a heading marker scales with its
  // heading instead of sitting at body size beside it.
  '.cm-exec-h1': {
    fontSize: '26px',
    fontWeight: '640',
    lineHeight: '1.22',
    letterSpacing: '-0.02em',
    marginTop: '34px',
    marginBottom: '10px',
  },
  '.cm-exec-h2': {
    fontSize: '18.5px',
    fontWeight: '620',
    lineHeight: '1.3',
    letterSpacing: '-0.01em',
    marginTop: '30px',
    marginBottom: '8px',
  },
  '.cm-exec-h3': {
    fontSize: '15.5px',
    fontWeight: '600',
    lineHeight: '1.4',
    marginTop: '22px',
    marginBottom: '6px',
  },
  '.cm-exec-h4, .cm-exec-h5, .cm-exec-h6': {
    fontSize: '15px',
    fontWeight: '600',
    marginTop: '18px',
    marginBottom: '4px',
  },
  '.cm-exec-paragraph-start': { marginTop: '14px' },
  '.cm-exec-list-start': { marginTop: '12px' },
  '.cm-exec-quote': {
    borderLeft: '2px solid var(--color-border-strong)',
    paddingLeft: '14px',
    color: 'var(--color-muted-foreground)',
  },
  '.cm-exec-quote-start': { marginTop: '14px' },
  // The `---` bytes stay visible and quiet. Collapsing the line box to draw a
  // border instead would look tidier and would put the caret somewhere the
  // person cannot see, which is a bad trade on a line they can still edit.
  '.cm-exec-rule': {
    marginTop: '24px',
    marginBottom: '24px',
    color: 'var(--color-muted-foreground)',
    letterSpacing: '0.3em',
  },

  // --- inline ---------------------------------------------------------------
  '.cm-exec-append': {
    backgroundColor: 'var(--color-accent)',
    borderRadius: 'var(--radius-compact-control)',
  },
  '.cm-exec-inline-code': {
    fontFamily: 'var(--font-mono-family)',
    fontSize: '0.92em',
    backgroundColor: 'var(--color-muted)',
    borderRadius: 'var(--radius-compact-control)',
    padding: '0.1em 0.3em',
  },
  '&.cm-editor .cm-cursor, &.cm-editor .cm-dropCursor': {
    borderLeftColor: 'var(--color-foreground)',
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
    { backgroundColor: 'var(--color-accent)' },
  '.cm-placeholder': { color: 'var(--color-muted-foreground)' },

  // A durable marker the engine owns, concealed from the reader but never
  // removed from the bytes. Zero width so it cannot shift the line it ends.
  '.cm-exec-hidden-marker': { display: 'none' },

  // --- task list ------------------------------------------------------------
  '.cm-exec-task': {
    display: 'inline-flex',
    width: '14px',
    height: '14px',
    marginRight: '8px',
    verticalAlign: 'text-bottom',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 'var(--radius-compact-control)',
    border: '1px solid var(--color-border-strong)',
    backgroundColor: 'var(--color-card)',
    cursor: 'default',
    color: 'var(--color-primary-foreground)',
    fontSize: '10px',
    lineHeight: '1',
    userSelect: 'none',
    transition: 'background-color var(--duration-fast), border-color var(--duration-fast)',
  },
  '.cm-exec-task[data-checked="true"]': {
    backgroundColor: 'var(--color-primary)',
    borderColor: 'var(--color-primary)',
  },
  // --- table ----------------------------------------------------------------
  '.cm-exec-table': {
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-foreground)',
  },
  '.cm-exec-table-delimiter': { color: 'var(--color-muted-foreground)' },

  // --- concealed syntax -----------------------------------------------------
  // A bullet drawn in place of whichever of `-`, `*`, or `+` the file uses, so
  // a list reads the same however it was written.
  '.cm-exec-bullet': { color: 'var(--color-muted-foreground)' },
  // Link text keeps the accent but not the underline: a document full of
  // underlines reads as a page of links rather than a page with links in it.
  '.cm-exec-link': { color: 'var(--color-primary)' },

  // --- block widgets --------------------------------------------------------
  // A rendered block is a card on the same axis as prose, allowed to break out
  // symmetrically so a diagram is not squeezed into the reading measure.
  '.cm-exec-block': {
    marginTop: '18px',
    marginBottom: '18px',
    marginLeft: `-${BREAKOUT}px`,
    marginRight: `-${BREAKOUT}px`,
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-card)',
    backgroundColor: 'var(--color-card)',
    overflow: 'hidden',
  },
  '.cm-exec-block-header': {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    height: '32px',
    padding: '0 10px 0 12px',
    borderBottom: '1px solid var(--color-border)',
    color: 'var(--color-muted-foreground)',
    fontSize: 'var(--type-hint-size)',
    lineHeight: 'var(--type-hint-line-height)',
  },
  '.cm-exec-block-label': {
    flex: '1',
    minWidth: '0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  '.cm-exec-block-action': {
    display: 'inline-flex',
    alignItems: 'center',
    height: '22px',
    padding: '0 8px',
    borderRadius: 'var(--radius-compact-control)',
    border: '1px solid transparent',
    background: 'transparent',
    color: 'var(--color-muted-foreground)',
    font: 'inherit',
    cursor: 'pointer',
    // Hidden until the block is hovered or something inside it has focus, so a
    // page of diagrams is not a page of buttons.
    opacity: '0',
    transition: 'opacity var(--duration-fast), color var(--duration-fast)',
  },
  '.cm-exec-block:hover .cm-exec-block-action, .cm-exec-block:focus-within .cm-exec-block-action':
    { opacity: '1' },
  '.cm-exec-block-action:hover': {
    backgroundColor: 'var(--color-muted)',
    color: 'var(--color-foreground)',
  },
  '.cm-exec-block-action:focus-visible': {
    opacity: '1',
    outline: 'none',
    borderColor: 'var(--color-ring)',
  },
  '.cm-exec-block-body': {
    display: 'flex',
    justifyContent: 'center',
    padding: '16px',
    overflowX: 'auto',
  },
  '.cm-exec-block-body svg': { maxWidth: '100%', height: 'auto' },
  '.cm-exec-block-message': {
    padding: '14px 16px',
    color: 'var(--color-muted-foreground)',
    fontSize: 'var(--type-caption-size)',
    lineHeight: 'var(--type-caption-line-height)',
  },
  '.cm-exec-block-source': {
    margin: '0',
    padding: '12px 16px',
    fontFamily: 'var(--font-mono-family)',
    fontSize: '12.5px',
    lineHeight: '1.6',
    color: 'var(--color-foreground)',
    whiteSpace: 'pre',
    overflowX: 'auto',
  },
  // A fence that is staying as source still reads as a block, not as prose.
  '.cm-exec-fence': {
    backgroundColor: 'var(--color-muted)',
    fontFamily: 'var(--font-mono-family)',
    fontSize: '12.5px',
  },
  '.cm-exec-fence-first': {
    marginTop: '18px',
    borderTopLeftRadius: 'var(--radius-card)',
    borderTopRightRadius: 'var(--radius-card)',
    paddingTop: '10px',
  },
  '.cm-exec-fence-last': {
    marginBottom: '18px',
    borderBottomLeftRadius: 'var(--radius-card)',
    borderBottomRightRadius: 'var(--radius-card)',
    paddingBottom: '10px',
  },

  // --- search panel ---------------------------------------------------------
  // The panel is kept in the DOM for its commands but never shown; Exec draws
  // its own find overlay. Styling it anyway means a future reveal is not a
  // white rectangle, and costs nothing while it is hidden.
  '.cm-panels': {
    backgroundColor: 'var(--color-popover)',
    color: 'var(--color-popover-foreground)',
    border: 'none',
  },
  '.cm-panels.cm-panels-bottom, .cm-panels.cm-panels-top': {
    borderColor: 'var(--color-border)',
  },
  '.cm-searchMatch': {
    backgroundColor: 'var(--color-accent)',
    borderRadius: 'var(--radius-compact-control)',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'var(--color-primary)',
    color: 'var(--color-primary-foreground)',
  },
  '.cm-selectionMatch': { backgroundColor: 'var(--color-muted)' },
} as const;

/**
 * Space above a heading is margin, applied by `blockLayout`. The highlight
 * style therefore carries colour and emphasis only, never geometry.
 */
const highlight = HighlightStyle.define([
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
  // Markdown syntax the reader does not need to read: heading hashes, list
  // bullets, fence backticks. Present, honest, and quiet.
  {
    tag: [tags.meta, tags.processingInstruction],
    color: 'var(--color-muted-foreground)',
    opacity: '0.5',
  },
]);

// Built once per mode rather than per reconfigure: `EditorView.theme` injects a
// stylesheet, and rebuilding it on every theme flip would leak style elements.
const darkChrome = EditorView.theme(chrome, { dark: true });
const lightChrome = EditorView.theme(chrome, { dark: false });

/**
 * Full visual theme for the canvas.
 *
 * `dark` must reflect the live app theme. It selects which base theme
 * CodeMirror layers underneath ours, which is what keeps editor-owned chrome
 * from painting light panels on a dark page.
 */
export function canvasTheme(dark: boolean): Extension {
  return [dark ? darkChrome : lightChrome, syntaxHighlighting(highlight)];
}
