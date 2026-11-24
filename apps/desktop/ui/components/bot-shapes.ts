import type { BotShapeId } from '../entities/harness/model/personal-appearance.js';

/**
 * Shell outlines on the avatar's 32x32 grid. Every outline leaves the visor (x 6.5-25.5, y 10.5-24.5)
 * inside it; the bevel, glint and detail are clipped to the outline, so a shape never needs its own.
 */
export const BOT_SHAPE_PATHS: Readonly<Record<BotShapeId, string>> = {
  octagon: 'M7 5H25L29 9V24L25 28H7L3 24V9Z',
  wedge: 'M9 4H25L30 9V22L23 28H3V10Z',
  hex: 'M10 3H22L28 9V23L22 29H10L4 23V9Z',
  kite: 'M7 6L25 3L31 15L25 27L7 25L2 16Z',
  notch: 'M3 4H10V6H22V4H29V27H22V25H10V27H3Z',
  pennant: 'M5 6H23L29 12V26H11L5 20Z',
  flag: 'M12 3H27V20L18 29H4V12Z',
  gem: 'M9 4H23L29 10V19L23 27H9L3 19V10Z',
  pill: 'M9 5H23A6 6 0 0 1 29 11V22A6 6 0 0 1 23 28H9A6 6 0 0 1 3 22V11A6 6 0 0 1 9 5Z',
  dome: 'M3 28V17A13 13 0 0 1 16 4A13 13 0 0 1 29 17V28Z',
  ears: 'M7 5H25V9H30V22H25V28H7V22H2V9H7Z',
  tab: 'M3 6H11V3H21V6H29V28H3Z',
  shield: 'M16 3L28 6V20C28 25 22 28.5 16 29.5C10 28.5 4 25 4 20V6Z',
  arch: 'M3 29V16A13 13 0 0 1 29 16V29H22V26H10V29Z',
  squircle: 'M12 3H20A9 9 0 0 1 29 12V20A9 9 0 0 1 20 29H12A9 9 0 0 1 3 20V12A9 9 0 0 1 12 3Z',
  scoop: 'M7 4H25A3 3 0 0 0 28 7V25A3 3 0 0 0 25 28H7A3 3 0 0 0 4 25V7A3 3 0 0 0 7 4Z',
  trapezoid: 'M7 5H25L30 28H2Z',
  snip: 'M3 4H21L29 12V28H3Z',
};
