/**
 * The one floating bar every canvas control group sits in: 32 px tall with 2 px of padding around 28 px
 * controls. The bar's 12 px radius minus that padding leaves the controls' 9 px radius concentric with it,
 * so a hover can never poke out of a corner.
 */
export const CHROME_BAR =
  "flex h-8 items-center gap-0.5 rounded-card border border-border bg-canvas-panel p-0.5 shadow-canvas-panel";
