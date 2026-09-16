import { syntaxHighlighting } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

import { canvasChrome } from './chrome.js';
import { canvasHighlight } from './highlight.js';

// Build once per appearance. Rebuilding EditorView.theme leaks style elements.
const darkChrome = EditorView.theme(canvasChrome, { dark: true });
const lightChrome = EditorView.theme(canvasChrome, { dark: false });

/** Full visual theme for the Canvas, parameterized by the live app appearance. */
export function canvasTheme(dark: boolean): Extension {
  return [dark ? darkChrome : lightChrome, syntaxHighlighting(canvasHighlight)];
}
