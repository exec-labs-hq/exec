/** Rail widths in px: the sidebar starts at 280 and the right panel at 300; both resize within min/max. */
export const RAIL_WIDTH = { default: 280, rightDefault: 300, min: 220, max: 420 } as const;

export type RailSide = 'left' | 'right';

export function railWidthProperty(side: RailSide): `--rail-${RailSide}-width` {
  return `--rail-${side}-width`;
}
