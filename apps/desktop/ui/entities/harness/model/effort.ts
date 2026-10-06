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

