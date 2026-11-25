import { RAIL_WIDTH, railWidthProperty, type RailSide } from './rail-width.js';

const MAIN_MIN_WIDTH = 540;
const COLLAPSED_SIDEBAR_WIDTH = 52;

interface RailResizeOptions {
  side: RailSide;
  /** Element whose ownerDocument / defaultView owns the drag listeners. */
  target?: Element | null;
  /** Maps a pointer event to the rail's clamped width. */
  widthFor: (event: PointerEvent) => number;
  /** Receives the final width once the drag ends. */
  onCommit: (width: number) => void;
}

/**
 * Computes the active maximum width budget for `side` matching `console.css`
 * (`100vw - 540px` split dynamically with the opposite rail). Falls back to
 * `RAIL_WIDTH.max` when `innerWidth <= 0` (such as zero-size test environments).
 */
export function resolveActiveRailMax(side: RailSide, doc: Document = document): number {
  const view = doc.defaultView ?? window;
  const viewportWidth = view.innerWidth;
  if (!viewportWidth || viewportWidth <= 0) return RAIL_WIDTH.max;

  const root = doc.getElementById('root');
  const roomForRails = viewportWidth - MAIN_MIN_WIDTH;
  if (!root) {
    return Math.max(RAIL_WIDTH.min, Math.min(RAIL_WIDTH.max, roomForRails));
  }

  const sidebarOn = root.dataset.sidebar !== 'off';
  const rightPanelOn = root.dataset.rightpanel === 'on' && viewportWidth >= 980;

  let budget = roomForRails;
  if (!sidebarOn) {
    budget = roomForRails - COLLAPSED_SIDEBAR_WIDTH;
  } else if (rightPanelOn) {
    const halfRoom = roomForRails / 2;
    const otherSide: RailSide = side === 'left' ? 'right' : 'left';
    const rawOther = Number.parseFloat(root.style.getPropertyValue(railWidthProperty(otherSide)));
    const fallbackOther = otherSide === 'left' ? RAIL_WIDTH.default : RAIL_WIDTH.rightDefault;
    const otherWidth = Number.isFinite(rawOther) && rawOther > 0 ? rawOther : fallbackOther;
    // Matches CSS clamp(220px, var(--half-room), var(--rail-other-width)):
    const otherClamped = Math.max(RAIL_WIDTH.min, Math.min(otherWidth, Math.max(RAIL_WIDTH.min, halfRoom)));
    budget = Math.max(halfRoom, roomForRails - otherClamped);
  }

  return Math.max(RAIL_WIDTH.min, Math.min(RAIL_WIDTH.max, Math.floor(budget)));
}

/**
 * Drags a rail's width without involving React: the width is written straight
 * to the grid's custom property at most once per frame, and React state is
 * updated a single time when the pointer is released. Returns an abort cleanup
 * function so unmounting mid-drag tears down listeners without committing.
 */
export function beginRailResize({ side, target, widthFor, onCommit }: RailResizeOptions): () => void {
  const doc = target?.ownerDocument ?? document;
  const view = doc.defaultView ?? window;
  const root = doc.getElementById('root');
  if (!root || root.dataset.resizing) return () => {};
  // Suppresses the toggle animation so the rail tracks the pointer 1:1.
  root.dataset.resizing = side;
  const property = railWidthProperty(side);
  let frame = 0;
  let latest: number | null = null;
  let active = true;

  const apply = (): void => {
    frame = 0;
    if (latest !== null) root.style.setProperty(property, `${latest}px`);
  };
  const onMove = (event: PointerEvent): void => {
    const effectiveMax = resolveActiveRailMax(side, doc);
    latest = Math.max(RAIL_WIDTH.min, Math.min(effectiveMax, widthFor(event)));
    if (!frame) frame = view.requestAnimationFrame(apply);
  };
  const cleanup = (commit: boolean): void => {
    if (!active) return;
    active = false;
    view.cancelAnimationFrame(frame);
    view.removeEventListener('pointermove', onMove);
    view.removeEventListener('pointerup', onRelease);
    view.removeEventListener('pointercancel', onRelease);
    view.removeEventListener('blur', onRelease);
    doc.body.style.cursor = '';
    delete root.dataset.resizing;
    if (!commit || latest === null) return;
    apply();
    onCommit(latest);
  };
  const onRelease = (): void => cleanup(true);

  view.addEventListener('pointermove', onMove);
  view.addEventListener('pointerup', onRelease);
  view.addEventListener('pointercancel', onRelease);
  view.addEventListener('blur', onRelease);
  doc.body.style.cursor = 'col-resize';

  return () => cleanup(false);
}
