const canvasPanes = new Set<HTMLElement>();
const composerZones = new Set<HTMLElement>();

/** Registers a mounted Canvas pane element for native drag-and-drop hit-testing. */
export function registerCanvasDropPane(element: HTMLElement): () => void {
  canvasPanes.add(element);
  return () => {
    canvasPanes.delete(element);
  };
}

/** Registers a mounted floating Composer dock element so drops over it route to Composer, not Canvas. */
export function registerComposerDropZone(element: HTMLElement): () => void {
  composerZones.add(element);
  return () => {
    composerZones.delete(element);
  };
}

function visibleRectAt(element: HTMLElement | null | undefined, cssX: number, cssY: number): DOMRect | null {
  if (!element || !element.isConnected || element.closest('[hidden]')) return null;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  if (cssX < rect.left || cssX > rect.right || cssY < rect.top || cssY > rect.bottom) return null;
  return rect;
}

function isOverComposerZone(cssX: number, cssY: number, localComposer?: HTMLElement | null): boolean {
  if (visibleRectAt(localComposer, cssX, cssY)) return true;
  for (const zone of composerZones) {
    if (visibleRectAt(zone, cssX, cssY)) return true;
  }
  return false;
}

/** Returns `pane`'s bounding rect when CSS client coordinates `(cssX, cssY)` hit it outside any Composer dock. */
export function hitTestCanvasDropPane(pane: HTMLElement | null, cssX: number, cssY: number): DOMRect | null {
  const box = visibleRectAt(pane, cssX, cssY);
  if (!box || isOverComposerZone(cssX, cssY)) return null;
  return box;
}

/**
 * Converts a native physical window coordinate using Tauri's `window.scaleFactor()` (with
 * `window.devicePixelRatio` fallback) and returns true when the drop belongs to a visible Canvas pane.
 */
export function isPhysicalPointOverCanvas(
  position?: { x: number; y: number },
  composerElement?: HTMLElement | null,
  scaleFactor?: number,
): boolean {
  if (!position) return false;
  const scale =
    typeof scaleFactor === 'number' && Number.isFinite(scaleFactor) && scaleFactor > 0
      ? scaleFactor
      : typeof window !== 'undefined' && window.devicePixelRatio > 0
        ? window.devicePixelRatio
        : 1;
  const cssX = position.x / scale;
  const cssY = position.y / scale;
  if (!Number.isFinite(cssX) || !Number.isFinite(cssY)) return false;
  if (isOverComposerZone(cssX, cssY, composerElement)) return false;
  for (const pane of canvasPanes) {
    if (visibleRectAt(pane, cssX, cssY)) return true;
  }
  return false;
}
