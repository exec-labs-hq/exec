/**
 * How hard the selected model is asked to think.
 *
 * The rungs are **reported by the coding agent, never inferred here**. That is
 * the whole point of this file's shape. An earlier version guessed a model's
 * ladder from its id, and it was wrong the first time it met a real catalog:
 * Codex `0.153.4` alone advertises four rungs for `gpt-5.2`, five for
 * `gpt-5.6-luna`, and six for `gpt-5.6-sol` (`low`, `medium`, `high`, `xhigh`,
 * `max`, `ultra`), with per-model defaults that differ inside one catalog.
 * Nothing about that is derivable from a model name, and a vendor adds a rung
 * between releases without asking.
 *
 * So an effort id is an opaque vendor string everywhere in Exec. It travels
 * from the harness's own model catalog, through the picker, back to the harness
 * with the next turn, unchanged. This module owns only what the vendor does not
 * give us: how to say a rung out loud, and how to move between them.
 */
import type {
  HarnessModel,
  HarnessModelEffort,
} from '../../../../packages/core/src/harness-host/protocol.js';

/**
 * Names for the rungs vendors actually ship today.
 *
 * A lookup, not a contract: an id that is not here is still a valid rung and is
 * simply titled from its own text. Nothing is ever hidden because Exec has no
 * name for it.
 */
const KNOWN_LABEL: Record<string, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  'x-high': 'Extra high',
  xlow: 'Extra low',
  max: 'Max',
  ultra: 'Ultra',
};

/** What a rung is called in the interface. */
export function modelEffortLabel(effortId: string): string {
  const known = KNOWN_LABEL[effortId.toLowerCase()];
  if (known) return known;
  // Sentence case from the vendor's own token, so a rung shipped after this
  // build still reads as a word rather than as an identifier.
  const words = effortId.replace(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The rungs a model offers, weakest first, exactly as its harness reported. */
export function modelEfforts(model: HarnessModel | null | undefined): readonly HarnessModelEffort[] {
  return model?.efforts ?? [];
}

/**
 * Where a model's ladder sits before anyone touches it.
 *
 * The harness's own default wins, always. It is what the model would run at if
 * Exec sent nothing, so anything else would mean the control opens claiming one
 * setting while the agent quietly uses another - and, now that the choice is
 * actually sent, would silently pay for a rung nobody asked for. Only when a
 * harness declares no default does this fall back to `medium`, and then to the
 * middle of whatever ladder exists.
 */
export function defaultModelEffort(model: HarnessModel | null | undefined): string | null {
  const efforts = modelEfforts(model);
  if (efforts.length === 0) return null;
  const declared = model?.defaultEffort;
  if (declared && efforts.some((effort) => effort.id === declared)) return declared;
  const medium = efforts.find((effort) => effort.id.toLowerCase() === 'medium');
  return medium?.id ?? efforts[Math.floor((efforts.length - 1) / 2)]?.id ?? null;
}

/**
 * The rung one click moves to.
 *
 * Clicking climbs and wraps back to the first rung past the top, so the whole
 * ladder is reachable from a single control with no modifier and no menu.
 */
export function nextModelEffort(
  efforts: readonly HarnessModelEffort[],
  current: string | null,
): string | null {
  if (efforts.length === 0) return null;
  const index = efforts.findIndex((effort) => effort.id === current);
  return efforts[(index + 1) % efforts.length]?.id ?? null;
}

/**
 * The rung an arrow key moves to.
 *
 * Stepping stops at the ends rather than wrapping: a click is a cycle through a
 * small set, but an arrow key is a direction, and a direction that silently
 * jumps from the top of the ladder to the bottom is how someone runs an
 * expensive model at the wrong setting without noticing.
 */
export function stepModelEffort(
  efforts: readonly HarnessModelEffort[],
  current: string | null,
  direction: 1 | -1,
): string | null {
  if (efforts.length === 0) return null;
  const found = efforts.findIndex((effort) => effort.id === current);
  const index = found === -1 ? 0 : found;
  const next = Math.min(efforts.length - 1, Math.max(0, index + direction));
  return efforts[next]?.id ?? null;
}

/**
 * The ladder and the rung in force for one model.
 *
 * Choices are kept per model, so returning to a model returns to the setting it
 * was left on, and a model that has never been touched opens on its own
 * declared default instead of inheriting a rung from an unrelated one.
 */
export function resolveModelEffort(
  chosen: Readonly<Record<string, string>>,
  model: HarnessModel | null | undefined,
): { efforts: readonly HarnessModelEffort[]; effort: string | null } {
  const efforts = modelEfforts(model);
  if (efforts.length === 0) return { efforts, effort: null };
  const picked = model ? chosen[model.id] : undefined;
  return {
    efforts,
    // A stored rung this model does not offer is not a rung. That happens when
    // a vendor removes one, and the model's own default is the truthful answer.
    effort: picked && efforts.some((effort) => effort.id === picked)
      ? picked
      : defaultModelEffort(model),
  };
}
