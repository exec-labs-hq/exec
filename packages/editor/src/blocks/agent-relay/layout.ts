export const RELAY_WIDTH = 1280;
export const RELAY_HEIGHT = 720;

export const RELAY_ORIGIN = { x: 640, y: 412 };

export const RELAY_BOX = {
  header: { x: 64, y: 36, width: 1152, height: 24 },
  headline: { x: 64, y: 91, width: 1152, height: 66 },
  subtitle: { x: 64, y: 169, width: 1152, height: 23 },
  signal: { x: 585, y: 357, width: 110, height: 110 },
  docs: { x: 128, y: 300, width: 278, height: 140 },
  design: { x: 836, y: 220, width: 278, height: 140 },
  verification: { x: 832, y: 466, width: 278, height: 140 },
  board: { x: 316, y: 233, width: 648, height: 306 },
  detail: { x: 700, y: 233, width: 428, height: 298 },
  footer: { x: 64, y: 647, width: 1152, height: 33 },
} as const;
