import type { PaletteItem } from './types.js';

const SCORE_PREFIX = 100;
const SCORE_WORD_START = 80;
const SCORE_SUBSTRING = 60;
const SCORE_KEYWORD = 40;
const SCORE_DETAIL = 25;

export function tokenize(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

function isWordBoundary(text: string, index: number): boolean {
  return index === 0 || !/[a-z0-9]/.test(text[index - 1] ?? '');
}

/** Best label score for one token: prefix, then start of any word, then anywhere. 0 means no match. */
function scoreLabel(label: string, token: string): number {
  let best = 0;
  for (let index = label.indexOf(token); index !== -1; index = label.indexOf(token, index + 1)) {
    if (index === 0) return SCORE_PREFIX;
    best = Math.max(best, isWordBoundary(label, index) ? SCORE_WORD_START : SCORE_SUBSTRING);
  }
  return best;
}

function scoreToken(item: PaletteItem, token: string): number {
  const { detail, keywords } = item.auxiliaryData;
  const label = scoreLabel(item.label.toLowerCase(), token);
  if (label > 0) return label;
  if (keywords.some((keyword) => keyword.toLowerCase().includes(token))) return SCORE_KEYWORD;
  if (detail?.toLowerCase().includes(token)) return SCORE_DETAIL;
  return 0;
}

/** Every token must match somewhere; the item score is the sum, so tighter matches rank higher. */
export function scoreItem(item: PaletteItem, tokens: readonly string[]): number {
  let total = 0;
  for (const token of tokens) {
    const score = scoreToken(item, token);
    if (score === 0) return 0;
    total += score;
  }
  return total;
}

/** Ranked matches, best first. Ties prefer the most recently active item, then source order. */
export function rankItems(items: readonly PaletteItem[], tokens: readonly string[], limit: number): PaletteItem[] {
  return items
    .map((item, order) => ({ item, order, score: scoreItem(item, tokens) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) =>
      b.score - a.score
      || (b.item.auxiliaryData.updatedAt ?? 0) - (a.item.auxiliaryData.updatedAt ?? 0)
      || a.order - b.order)
    .slice(0, limit)
    .map((entry) => entry.item);
}
