import { useEffect, useState } from 'react';
import { loadStudioCanvasKit } from './canvaskit-loader.js';

type Preparation = {
  attempt: number;
  promise: ReturnType<typeof loadStudioCanvasKit>;
};

/** Start the existing shared loader while the session opens; keep this attempt's rejection. */
export function useCanvasKitPreparation(attempt: number): Preparation['promise'] | null {
  const [prepared, setPrepared] = useState<Preparation | null>(null);
  useEffect(() => {
    const promise = loadStudioCanvasKit();
    // Handle an early rejection without replacing the captured rejected promise.
    void promise.catch(() => undefined);
    setPrepared({ attempt, promise });
  }, [attempt]);
  return prepared?.attempt === attempt ? prepared.promise : null;
}
