import { useEffect, useState } from 'react';

/**
 * The current time, refreshed every frame while something on the surface can still change, and once
 * more when it settles. A surface that is only holding a finished Board redraws nothing.
 */
export function useAnimationClock(settledAt: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let frame = 0;
    const tick = (): void => {
      const current = Date.now();
      setNow(current);
      if (current < settledAt) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [settledAt]);
  return now;
}
