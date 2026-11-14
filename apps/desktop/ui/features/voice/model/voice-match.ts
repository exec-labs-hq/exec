/**
 * Forgiving name matching for what speech recognition heard.
 *
 * Why: the delegate model hears names as speech recognition spelled them ("Exact" for "Exec"), so a
 * name is matched by its letters, tier by tier, and a tie is reported rather than guessed.
 * Pure data in and out so every rule is tested without a screen.
 */

export type Match<T> = { kind: 'one'; item: T } | { kind: 'many'; items: T[] } | { kind: 'none' };

/** Letters and digits only, lower case, accents folded: "Claude-Code" and "claude code" are the same. */
export const squash = (text: string): string =>
  text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

const FILLERS = new Set(['the', 'project', 'repository', 'repo', 'workspace', 'agent', 'model']);
const EXEC_HOMOPHONES: Readonly<Record<string, string>> = {
  exact: 'exec',
  exac: 'exec',
  xac: 'exec',
  exek: 'exec',
  exect: 'exec',
  mewz: 'muse',
  muze: 'muse',
  musecode: 'musecode',
  qwencli: 'qwencode',
  kimmy: 'kimi',
  keemy: 'kimi',
  kimicli: 'kimicode',
  grock: 'grok',
  grokcli: 'grokbuild',
  hermez: 'hermes',
  hermis: 'hermes',
  curser: 'cursor',
  kursor: 'cursor',
  ohmp: 'omp',
  pryme: 'prime',
  droyd: 'droid',
};

function queryTokens(text: string): string[] {
  const tokens = text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/gu)
    .filter(Boolean);
  while (tokens.length > 1 && FILLERS.has(tokens[0]!)) tokens.shift();
  while (tokens.length > 1 && FILLERS.has(tokens.at(-1)!)) tokens.pop();
  return tokens;
}

function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = prev[j]!;
      prev[j] = a[i - 1] === b[j - 1] ? diag : 1 + Math.min(diag, temp, prev[j - 1]!);
      diag = temp;
    }
  }
  return prev[b.length]!;
}

/**
 * The best match for what the person said: exact, then a name that starts with it, then one that
 * contains it, then a close spelling match. A tier with several matches is ambiguous and is reported
 * as such, never guessed.
 */
export function matchName<T>(query: string, items: readonly T[], nameOf: (item: T) => string): Match<T> {
  const tokens = queryTokens(query);
  for (const exact of [squash(query), tokens.join('')]) {
    if (exact === '') continue;
    const hits = items.filter((item) => squash(nameOf(item)) === exact);
    if (hits.length === 1) return { kind: 'one', item: hits[0] as T };
    if (hits.length > 1) return { kind: 'many', items: hits };
  }
  const squashed = tokens.map((token) => EXEC_HOMOPHONES[token] ?? token).join('');
  const wanted = EXEC_HOMOPHONES[squashed] ?? squashed;
  if (wanted === '') return { kind: 'none' };
  const tiers: Array<(name: string) => boolean> = [
    (name) => name === wanted,
    (name) => name.startsWith(wanted),
    (name) => wanted.length >= 3 && name.includes(wanted),
    (name) =>
      wanted.length >= 4 &&
      name.length >= 3 &&
      editDistance(name, wanted) <= (Math.min(name.length, wanted.length) >= 5 ? 2 : 1),
  ];
  for (const test of tiers) {
    const hits = items.filter((item) => test(squash(nameOf(item))));
    if (hits.length === 1) return { kind: 'one', item: hits[0] as T };
    if (hits.length > 1) return { kind: 'many', items: hits };
  }
  return { kind: 'none' };
}
