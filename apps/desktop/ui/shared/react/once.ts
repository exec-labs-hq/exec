/**
 * useEmitOnceAfterPaint — fire a one-shot emit after the component's first
 * real painted frame, exactly once per page lifetime.
 * Why: this carries the console:ready ack of Flow F's zero-audio-gap rule
 * (report §9): the core keeps the pill on screen and collapses it ONLY after
 * the console confirms it has painted — at no frame mid-session is neither face
 * visible. Emitting before paint would flash an empty console; emitting twice
 * would desync the core, which latches console:ready once per page.
 * How it fits: console root mounts → double rAF (paint fence) → emitConsoleReady() →
 * core swaps windows.
 */
import { useEffect, useRef } from 'react';

/**
 * Call `emit` once, after the first frame the browser actually committed.
 * Double requestAnimationFrame is the paint fence: the first rAF callback runs
 * *before* the first paint, the second is guaranteed to run after it. A ref
 * latch makes the shot truly single: StrictMode double-mounts effects in dev,
 * and the latch survives the mount → cleanup → remount cycle, so the emit can
 * never fire twice no matter how often React replays the effect.
 */
export function useEmitOnceAfterPaint(emit: () => void): void {
  const fired = useRef(false);
  const emitRef = useRef(emit);
  emitRef.current = emit; // latest closure, without re-arming the effect

  useEffect(() => {
    if (fired.current) return undefined; // already shot in a previous mount
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (fired.current) return; // belt-and-braces against replayed frames
        fired.current = true;
        emitRef.current();
      });
    });
    return () => {
      // Unmount before paint (StrictMode's dev remount lands here): cancel the
      // pending frames but keep the latch untouched — the surviving mount owns
      // the single shot. A genuinely dead component never acks ready.
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, []);
}
