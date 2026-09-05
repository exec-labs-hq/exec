/** Labels a reviewer is asked to lead a prose part with, in the order they appear. */
const LABELS = ['Impact', 'Verify', 'Fix', 'Why', 'Risk', 'Suggested fix'] as const;

export interface ReviewBodyPart {
  /** Prose is always inert text; code comes only from the strict labelled fence. */
  kind: 'prose' | 'code';
  /** Present when the part opened with a known label, e.g. `Fix`. */
  label: string | null;
  /** Prose text, or the code text for a code part. May be empty. */
  text: string;
  /** Bullet lines that followed, already stripped of their marker. */
  bullets: string[];
  /** A language identifier for an accepted code fence, otherwise null. */
  language: string | null;
}

function splitLabel(text: string): { label: string | null; rest: string } {
  for (const label of LABELS) {
    const prefix = `${label}:`;
    if (text.toLowerCase().startsWith(prefix.toLowerCase())) {
      return { label, rest: text.slice(prefix.length).trim() };
    }
  }
  return { label: null, rest: text };
}

function parseProseParts(body: string): ReviewBodyPart[] {
  const parts = body
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);

  return parts.map((part) => {
    const lines = part.split('\n').map((line) => line.trim()).filter(Boolean);
    const bullets: string[] = [];
    const prose: string[] = [];
    for (const line of lines) {
      const bullet = /^[-*\u2022]\s+/.exec(line);
      if (bullet) bullets.push(line.slice(bullet[0].length).trim());
      else prose.push(line);
    }
    const { label, rest } = splitLabel(prose.join(' '));
    return { kind: 'prose' as const, label, text: rest, bullets, language: null };
  });
}

/**
 * Turns a reviewer body into inert prose and explicitly-labelled code parts.
 *
 * A model can only opt into code through `Evidence:` or `Suggestion:` followed
 * by a language-tagged fence. Other fences remain plain text, which makes
 * malformed or prompt-injected output harmless.
 */
export function parseReviewBody(body: string): ReviewBodyPart[] {
  const normalized = body.replace(/\r\n/g, '\n');
  const parts: ReviewBodyPart[] = [];
  const fence = /(?:^|\n)(Evidence|Suggestion):[ \t]*\n```([a-zA-Z0-9_+-]+)[ \t]*\n([\s\S]*?)\n```(?=\n|$)/g;
  let cursor = 0;

  for (const match of normalized.matchAll(fence)) {
    const index = match.index ?? 0;
    parts.push(...parseProseParts(normalized.slice(cursor, index)));
    const code = match[3]?.trim();
    if (code) {
      parts.push({
        kind: 'code',
        label: match[1] ?? null,
        text: code,
        bullets: [],
        language: match[2]?.toLowerCase() ?? null,
      });
    }
    cursor = index + match[0].length;
  }
  parts.push(...parseProseParts(normalized.slice(cursor)));
  return parts;
}
