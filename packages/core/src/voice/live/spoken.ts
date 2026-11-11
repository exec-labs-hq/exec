/**
 * Turn an agent's reply into text that is fit to be spoken.
 *
 * Why: the agent writes for a screen (markdown, code, paths, links). The voice model paraphrases
 * what it is given, but handing it a code block or a wall of text makes it read symbols aloud or
 * ramble. This keeps the meaning and drops the screen-only parts; the full reply is still in the chat.
 */

/** Longer than this is cut at a sentence, so one result is never a monologue. */
export const MAX_SPOKEN_CHARS = 900;

export function spokenText(reply: string): string {
  const plain = reply
    .replace(/```[\s\S]*?```/g, ' (code on screen) ')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/[*_~>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= MAX_SPOKEN_CHARS) return plain;
  const cut = plain.slice(0, MAX_SPOKEN_CHARS);
  const sentenceEnd = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return `${sentenceEnd > MAX_SPOKEN_CHARS / 2 ? cut.slice(0, sentenceEnd + 1) : cut.trimEnd()} The rest is on screen.`;
}
