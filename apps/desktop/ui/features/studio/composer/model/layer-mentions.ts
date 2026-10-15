import type { LayerTreeModel } from '@exec-studio/input/layers/model';
import type { ComposerMentionOption, ComposerMentionResult } from '../../../conversations/composer/context/public.js';
import { chipKind, chipLabel } from './composer-chip.js';

/** The existing per-project node bound (contracts section 9): the most entries a search will look at. */
export const MENTION_VISIT_BOUND = 100_000;

/**
 * Case-insensitive substring match on layer names over the already-built current-page model, in tree
 * order. It stops at `limit` matches or the visit bound, and says so when it did not see everything.
 */
export function searchLayerModel(model: LayerTreeModel, query: string, limit: number): ComposerMentionResult {
  const needle = query.trim().toLowerCase();
  const options: ComposerMentionOption[] = [];
  let visited = 0;
  for (const layer of model.byId.values()) {
    if (visited >= MENTION_VISIT_BOUND) return { options, truncated: true };
    visited += 1;
    if (needle && !layer.name.toLowerCase().includes(needle)) continue;
    if (options.length >= limit) return { options, truncated: true };
    const label = chipLabel(layer.name, 120);
    const kind = chipKind(layer);
    options.push({ id: layer.id, label, detail: `${label} (${kind})`, glyph: kind });
  }
  return { options, truncated: false };
}
