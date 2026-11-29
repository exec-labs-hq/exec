import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/** The size every picture is composed at: a real Console window, not a thumbnail of one. */
export const STAGE_WIDTH = 980;
export const STAGE_HEIGHT = 620;

interface Fit { scale: number; x: number; y: number }

/**
 * Draws its children at full Console size and shrinks the whole picture to fit the space it has.
 *
 * Why: the pictures are built from the real components, whose sizes are tuned for a full window.
 * Squeezing them into a small panel by re-laying them out made everything look oversized and
 * crowded. Scaling the finished window keeps the proportions people will see in the app.
 * A ResizeObserver reports a size only when it changes, so nothing runs while it is at rest.
 */
export function SceneStage({ children }: { children: ReactNode }): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<Fit>({ scale: 0, x: 0, y: 0 });
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return undefined;
    const measure = (): void => {
      const { clientWidth: width, clientHeight: height } = element;
      const scale = Math.min(width / STAGE_WIDTH, height / STAGE_HEIGHT);
      setFit((current) => {
        const next = { scale, x: (width - STAGE_WIDTH * scale) / 2, y: (height - STAGE_HEIGHT * scale) / 2 };
        return current.scale === next.scale && current.x === next.x && current.y === next.y ? current : next;
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={host} className="relative size-full overflow-hidden">
      <div
        style={{
          width: STAGE_WIDTH, height: STAGE_HEIGHT,
          transform: `translate(${fit.x}px, ${fit.y}px) scale(${fit.scale})`, transformOrigin: 'top left',
          visibility: fit.scale === 0 ? 'hidden' : 'visible',
        }}
        className="absolute left-0 top-0"
      >
        {children}
      </div>
    </div>
  );
}
