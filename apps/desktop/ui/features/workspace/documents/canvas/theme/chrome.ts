import { canvasBlockChrome } from './chrome-blocks.js';
import { canvasLayoutChrome } from './chrome-layout.js';

/** Ordered Canvas selector map. Spread order preserves CodeMirror cascade order. */
export const canvasChrome = {
  ...canvasLayoutChrome,
  ...canvasBlockChrome,
} as const;
