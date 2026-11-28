export const MAX_RENDER_EDGE = 4096;
export const MAX_RENDER_PIXELS = 3840 * 2160;

/** Clamps render dimensions to the edge and pixel caps, preserving aspect ratio. Shared by the bridge and the realm. */
export function capDims(width, height) {
  let w = Math.max(1, Math.round(Number(width) || 1)), h = Math.max(1, Math.round(Number(height) || 1));
  const scale = Math.min(1, MAX_RENDER_EDGE / w, MAX_RENDER_EDGE / h, Math.sqrt(MAX_RENDER_PIXELS / (w * h)));
  if (scale < 1) { w = Math.max(1, Math.floor(w * scale)); h = Math.max(1, Math.floor(h * scale)); }
  return { width: w, height: h };
}
