interface RailResizeOptions {
  /** Custom property on `#root` that holds the rail's width in px. */
  cssVar: '--sidebar-width' | '--right-width';
  /** Maps a pointer event to the rail's clamped width. */
  widthFor: (event: PointerEvent) => number;
  /** Receives the final width once the drag ends. */
  onCommit: (width: number) => void;
}

/**
 * Drags a rail's width without involving React: the width is written straight
 * to the grid's custom property at most once per frame, and React state is
 * updated a single time when the pointer is released. Re-rendering the whole
 * Console on every pointer move is what made rail resizing feel rough.
 */
export function beginRailResize({ cssVar, widthFor, onCommit }: RailResizeOptions): void {
  const root = document.getElementById('root');
  if (!root) return;
  // Suppresses the toggle animation so the rail tracks the pointer 1:1.
  root.dataset.resizing = 'true';
  let frame = 0;
  let latest: number | null = null;

  const apply = (): void => {
    frame = 0;
    if (latest !== null) root.style.setProperty(cssVar, `${latest}px`);
  };
  const onMove = (event: PointerEvent): void => {
    latest = widthFor(event);
    if (!frame) frame = requestAnimationFrame(apply);
  };
  const stop = (): void => {
    cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', stop);
    window.removeEventListener('pointercancel', stop);
    document.body.style.cursor = '';
    delete root.dataset.resizing;
    if (latest === null) return;
    apply();
    onCommit(latest);
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', stop);
  window.addEventListener('pointercancel', stop);
  document.body.style.cursor = 'col-resize';
}
