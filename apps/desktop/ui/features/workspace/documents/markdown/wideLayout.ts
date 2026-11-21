import { createContext } from 'react';

/**
 * True where a document has a whole window to itself (a tab in its own window). The reading
 * column then gains an outline beside it instead of leaving the extra width empty.
 */
export const MarkdownWideLayoutContext = createContext(false);
