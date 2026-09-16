import { PROSE_WIDTH } from './metrics.js';

/** Editor chrome before block widgets, kept token-only for live theme changes. */
export const canvasLayoutChrome = {
  '&': {
    color: 'var(--color-foreground)',
    backgroundColor: 'transparent',
    fontSize: '15px',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: '1.62',
    overflow: 'visible',
  },
  '.cm-content': {
    padding: '0',
    caretColor: 'var(--color-foreground)',
    maxWidth: `${PROSE_WIDTH}px`,
    margin: '0 auto',
  },
  '.cm-line': { padding: '0' },
  '.cm-content > .cm-line:first-child': { marginTop: '0' },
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
  '.cm-exec-rule': {
    marginTop: '24px',
    marginBottom: '24px',
    color: 'var(--color-muted-foreground)',
    letterSpacing: '0.3em',
  },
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
  '.cm-exec-hidden-marker': { display: 'none' },
} as const;
