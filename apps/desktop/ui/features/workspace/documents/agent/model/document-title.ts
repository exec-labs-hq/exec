import { firstHeading } from './change-summary.js';

const PLACEHOLDER = /^untitled(?:-\d+)?\.md$/i;
const MAX_WORDS = 4;

/**
 * A short file name for a document the agent just wrote into an untitled tab.
 * Named documents keep their name; so does anything without a usable heading.
 */
export function generatedDocumentTitle(currentTitle: string, content: string): string | null {
  if (!PLACEHOLDER.test(currentTitle)) return null;
  const words = (firstHeading(content) ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .split(/\s+/).filter(Boolean).slice(0, MAX_WORDS);
  const stem = words.join(' ').replace(/^\.+/, '').trim();
  return stem ? `${stem}.md` : null;
}
