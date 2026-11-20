/** What stops a canvas from being saved under its current title, and what to offer instead. */
export type NameIssue = { kind: 'untitled' } | { kind: 'taken'; suggestion: string };

const PLACEHOLDER = /^untitled (?:canvas|sketch)(?: \d+)?$/i;
const MAX_TITLE = 256;

const key = (title: string) => title.trim().toLowerCase();

/** A saved canvas needs a real name that no other saved canvas in the project already uses (case-insensitive). */
export function canvasNameIssue(title: string, savedTitles: readonly string[]): NameIssue | null {
  const name = title.trim();
  if (!name || PLACEHOLDER.test(name)) return { kind: 'untitled' };
  const used = new Set(savedTitles.map(key));
  if (!used.has(key(name))) return null;
  for (let n = 2; ; n += 1) {
    const suffix = ` ${n}`;
    const candidate = `${name.slice(0, MAX_TITLE - suffix.length)}${suffix}`;
    if (!used.has(key(candidate))) return { kind: 'taken', suggestion: candidate };
  }
}
