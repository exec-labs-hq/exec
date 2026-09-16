import type {
  HarnessModel,
  HarnessModelEffort,
} from '../../../../../../../packages/core/src/harness-host/protocol.js';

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

/** What a vendor-reported reasoning rung is called in the interface. */
export function modelEffortLabel(effortId: string): string {
  const known = KNOWN_LABEL[effortId.toLowerCase()];
  if (known) return known;
  const words = effortId.replace(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The ladder a model offers, in the order reported by its harness. */
export function modelEfforts(model: HarnessModel | null | undefined): readonly HarnessModelEffort[] {
  return model?.efforts ?? [];
}

/** The vendor default wins. A local choice must still be offered by this model. */
export function defaultModelEffort(model: HarnessModel | null | undefined): string | null {
  const efforts = modelEfforts(model);
  if (efforts.length === 0) return null;
  const declared = model?.defaultEffort;
  if (declared && efforts.some((effort) => effort.id === declared)) return declared;
  const medium = efforts.find((effort) => effort.id.toLowerCase() === 'medium');
  return medium?.id ?? efforts[Math.floor((efforts.length - 1) / 2)]?.id ?? null;
}

/** Clicking progresses cyclically through the finite vendor-reported ladder. */
export function nextModelEffort(
  efforts: readonly HarnessModelEffort[],
  current: string | null,
): string | null {
  if (efforts.length === 0) return null;
  const index = efforts.findIndex((effort) => effort.id === current);
  return efforts[(index + 1) % efforts.length]?.id ?? null;
}

/** Arrow keys keep their directional meaning at either end of the ladder. */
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

export function resolveModelEffort(
  chosen: Readonly<Record<string, string>>,
  model: HarnessModel | null | undefined,
): { efforts: readonly HarnessModelEffort[]; effort: string | null } {
  const efforts = modelEfforts(model);
  if (efforts.length === 0) return { efforts, effort: null };
  const picked = model ? chosen[model.id] : undefined;
  return {
    efforts,
    effort: picked && efforts.some((effort) => effort.id === picked)
      ? picked
      : defaultModelEffort(model),
  };
}
