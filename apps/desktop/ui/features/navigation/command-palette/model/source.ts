import type { SearchSource } from '@astryxdesign/core/Typeahead';
import { rankItems, tokenize } from './rank.js';
import type { PaletteItem } from './types.js';

export const RECENT_LIMIT = 6;
export const RESULT_LIMIT = 50;

/** Opening view: the most recently active work, then the fixed destinations. */
export function bootstrapItems(items: readonly PaletteItem[]): PaletteItem[] {
  const recent = items
    .filter((item) => item.auxiliaryData.updatedAt !== undefined)
    .sort((a, b) => (b.auxiliaryData.updatedAt ?? 0) - (a.auxiliaryData.updatedAt ?? 0))
    .slice(0, RECENT_LIMIT)
    .map((item): PaletteItem => ({ ...item, auxiliaryData: { ...item.auxiliaryData, group: 'Recent' } }));
  const pages = items.filter((item) => item.auxiliaryData.kind === 'page');
  return [...recent, ...pages];
}

/** Synchronous, in-memory source. Cheap enough to re-rank on every keystroke. */
export function createPaletteSource(items: readonly PaletteItem[]): SearchSource<PaletteItem> {
  return {
    bootstrap: () => bootstrapItems(items),
    search: (query) => {
      const tokens = tokenize(query);
      return tokens.length === 0 ? bootstrapItems(items) : rankItems(items, tokens, RESULT_LIMIT);
    },
  };
}
