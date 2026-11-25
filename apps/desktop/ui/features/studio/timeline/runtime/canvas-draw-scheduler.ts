export interface FrameHost {
  requestAnimationFrame(callback: FrameRequestCallback): number;
  cancelAnimationFrame(handle: number): void;
}

export interface CanvasDrawScheduler {
  schedule(task: () => void): void;
  unschedule(task: () => void): void;
  dispose(): void;
}

/**
 * Coalesces visible `ClipCanvas` redraws into a single `requestAnimationFrame` pass.
 * `dispose()` cancels any pending frame and clears queued work while remaining safe across
 * React `<StrictMode>` effect cleanup + remount cycles.
 */
export function createCanvasDrawScheduler(host?: FrameHost | null): CanvasDrawScheduler {
  const pending = new Set<() => void>();
  let rafId: number | null = null;

  const resolveHost = (): FrameHost | null => {
    if (host) return host;
    return typeof window !== 'undefined' ? window : null;
  };

  const flush = () => {
    rafId = null;
    if (pending.size === 0) return;
    const batch = [...pending];
    pending.clear();
    for (const task of batch) {
      try {
        task();
      } catch {
        // Isolate individual canvas draw errors so sibling visible clips still paint.
      }
    }
  };

  return {
    schedule(task: () => void) {
      pending.add(task);
      if (rafId !== null) return;
      const win = resolveHost();
      if (!win) {
        flush();
        return;
      }
      rafId = win.requestAnimationFrame(flush);
    },
    unschedule(task: () => void) {
      pending.delete(task);
      if (pending.size === 0 && rafId !== null) {
        resolveHost()?.cancelAnimationFrame(rafId);
        rafId = null;
      }
    },
    dispose() {
      pending.clear();
      if (rafId !== null) {
        resolveHost()?.cancelAnimationFrame(rafId);
        rafId = null;
      }
    },
  };
}
