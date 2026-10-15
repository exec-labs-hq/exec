import type { InlinePreview } from './contracts.js';

export const TOOL_PREVIEW_LINE_LIMIT = 5;
const TOOL_PREVIEW_LINE_CHARACTERS = 240;

/** Count logical lines without allocating the full payload as an array of strings. */
export function toolPreview(body: string): InlinePreview {
  const text = body.trimEnd();
  const preview: string[] = [];
  let totalLines = 0;
  let shortened = false;
  let start = 0;
  while (start <= text.length) {
    const newline = text.indexOf('\n', start);
    const end = newline === -1 ? text.length : newline;
    totalLines += 1;
    if (preview.length < TOOL_PREVIEW_LINE_LIMIT) {
      const long = end - start > TOOL_PREVIEW_LINE_CHARACTERS;
      let cutoff = Math.min(end, start + TOOL_PREVIEW_LINE_CHARACTERS);
      // Keep UTF-16 surrogate pairs together at the character budget boundary.
      const last = text.charCodeAt(cutoff - 1);
      if (long && last >= 0xd800 && last <= 0xdbff) cutoff -= 1;
      preview.push(text.slice(start, cutoff) + (long ? '…' : ''));
      shortened ||= long;
    }
    if (newline === -1) break;
    start = newline + 1;
  }
  return { text: preview.join('\n'), totalLines, truncated: shortened || totalLines > TOOL_PREVIEW_LINE_LIMIT };
}
