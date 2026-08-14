/**
 * afterNextPaint — the paint fence, as one primitive.
 *
 * Why: several surfaces must not act until the person can actually see the
 * frame that was just committed. A single `requestAnimationFrame` is not that
 * guarantee: its callback runs *before* the browser paints the frame it was
 * scheduled for. Only the second nested frame is guaranteed to run after the
 * first has been painted.
 *
 * How it fits: state commit -> afterNextPaint(...) -> the work that must follow
 * visible pixels, such as acking `console:ready` or contacting a coding agent
 * after saved history is on screen.
 */

/**
 * Run `work` after the browser has painted the currently committed frame.
 *
 * Returns a cancel function for callers whose work becomes irrelevant before
 * those frames arrive, such as a component unmounting.
 */
export function afterNextPaint(work: () => void): () => void {
  let second = 0;
  const first = requestAnimationFrame(() => {
    second = requestAnimationFrame(work);
  });
  return () => {
    cancelAnimationFrame(first);
    cancelAnimationFrame(second);
  };
}
