/** The `@query` token that ends at the caret, or null when the caret is not inside one. */
export interface MentionToken {
  query: string;
  start: number;
  end: number;
}

const TOKEN = /(^|\s)@([^\s@]*)$/;

/** `@` counts only at the start of the draft or after whitespace, so `a@b` stays literal text. */
export function mentionTokenAt(text: string, caret: number): MentionToken | null {
  const match = TOKEN.exec(text.slice(0, caret));
  if (!match) return null;
  const query = match[2] ?? '';
  return { query, start: caret - query.length - 1, end: caret };
}

/** The draft with the token replaced by the chosen label, and the caret just after it. */
export function insertMention(text: string, token: MentionToken, label: string): { text: string; caret: number } {
  const inserted = `@${label} `;
  return { text: text.slice(0, token.start) + inserted + text.slice(token.end), caret: token.start + inserted.length };
}
