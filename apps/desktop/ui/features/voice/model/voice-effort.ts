/**
 * What a spoken effort level means for one model.
 *
 * Why: effort is a ladder each model reports for itself (low, medium, high, sometimes xhigh or max),
 * so "maximum" or "extra high" has to land on a rung that model really offers, or be refused with the
 * rungs it does have. A rung is never invented.
 * Pure data in and out so every rule is tested without a screen.
 */

import { matchName, squash, type Match } from './voice-match.js';

export interface VoiceEffort { id: string; name: string }

/** One model as the voice can see it: its names, its effort ladder, and the rung in use now. */
export interface VoiceModelInfo {
  id: string;
  name: string;
  isDefault: boolean;
  efforts: readonly VoiceEffort[];
  defaultEffort: string | null;
  effort: string | null;
}

const TOP = new Set(['maximum', 'maximal', 'highest', 'top', 'full']);
const BOTTOM = new Set(['minimum', 'lowest', 'least', 'bottom']);
const DEFAULT = new Set(['default', 'normal', 'standard', 'usual', 'reset']);

/** The rung a spoken level names: by id, by label, then by position ("maximum" is the top rung). */
export function matchEffort(spoken: string, model: VoiceModelInfo): Match<VoiceEffort> {
  const { efforts } = model;
  const word = squash(spoken);
  const exact = efforts.find((rung) => squash(rung.id) === word || squash(rung.name) === word);
  if (exact) return { kind: 'one', item: exact };
  const positional = TOP.has(word) ? efforts.at(-1)
    : BOTTOM.has(word) ? efforts[0]
      : DEFAULT.has(word) ? efforts.find((rung) => rung.id === model.defaultEffort) : undefined;
  if (positional) return { kind: 'one', item: positional };
  const byId = matchName(spoken, efforts, (rung) => rung.id);
  return byId.kind === 'none' ? matchName(spoken, efforts, (rung) => rung.name) : byId;
}
