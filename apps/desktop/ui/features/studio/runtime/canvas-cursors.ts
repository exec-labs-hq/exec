/**
 * Compact canvas cursors drawn like Figma's: a plain tailless arrow, a thin crosshair for every creation tool, and an open
 * or closed hand for panning. A cursor image cannot read CSS tokens and sits over any artwork, so these
 * are black shapes with a white halo, which stays legible on every canvas colour in both themes.
 * Keywords this module does not draw (text, resize, the input layer's own rotate image) pass through.
 */
const INK = "#000";
const HALO = "#fff";
/** Shapes are drawn on a 24 unit grid and shown at 20 px, a compact size that still reads on every artwork. */
const GRID = 24;
export const CURSOR_SIZE = 20;
const px = (units: number) => Math.round((units * CURSOR_SIZE) / GRID);

const wrap = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${CURSOR_SIZE}" height="${CURSOR_SIZE}" viewBox="0 0 ${GRID} ${GRID}">${body}</svg>`;

/**
 * The hand: a wide white halo, then the white body (the last path, so overlapping finger paths never
 * paint over each other's outlines), then every outline in black.
 */
const outlined = (paths: readonly string[]) => {
  const strokes = (color: string, width: number) =>
    `<g fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${paths.map((d) => `<path d="${d}"/>`).join("")}</g>`;
  return wrap(
    strokes(HALO, 5) + `<path d="${paths.at(-1)}" fill="${HALO}"/>` + strokes(INK, 2.2),
  );
};

/** A plain pointer, like Figma's: the tip, one straight edge, a small notch and the base. It has no tail. */
const ARROW = "M5 3v14.6l3.6-3.3h7.2z";
const CROSS = "M12 4v16M4 12h16";
const HAND = [
  "M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2",
  "M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2",
  "M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8",
  "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15",
];
const FIST = [
  "M18 11.5V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v1.4",
  "M14 10V8a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2",
  "M10 9.9V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v5",
  "M6 14a2 2 0 0 0-2-2a2 2 0 0 0-2 2",
  "M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-4a8 8 0 0 1-8-8 2 2 0 1 1 4 0",
];

const image = (svg: string, x: number, y: number, fallback: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${x} ${y}, ${fallback}`;

const DRAWN: Readonly<Record<string, string>> = {
  default: image(
    wrap(
      `<path d="${ARROW}" fill="${HALO}" stroke="${HALO}" stroke-width="3" stroke-linejoin="round"/>` +
        `<path d="${ARROW}" fill="${INK}"/>`,
    ),
    px(5),
    px(3),
    "default",
  ),
  crosshair: image(
    wrap(
      `<g stroke-linecap="round"><path d="${CROSS}" stroke="${HALO}" stroke-width="4"/><path d="${CROSS}" stroke="${INK}" stroke-width="1.8"/></g>`,
    ),
    px(12),
    px(12),
    "crosshair",
  ),
  grab: image(outlined(HAND), px(12), px(12), "grab"),
  grabbing: image(outlined(FIST), px(12), px(12), "grabbing"),
};

export function canvasCursor(cursor: string): string {
  return DRAWN[cursor] ?? cursor;
}
