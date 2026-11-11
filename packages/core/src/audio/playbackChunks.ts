/** Stop reading a playback producer when the native playback lifecycle settles. */
export async function* playbackChunks<T>(
  source: AsyncIterable<T>,
  terminal: Promise<void>,
): AsyncGenerator<T> {
  let stopped = false;
  let wake: (() => void) | null = null;
  const stop = (): void => {
    stopped = true;
    wake?.();
  };
  // One listener per playback, rather than one retained Promise.race reaction
  // per chunk of a potentially long-lived stream.
  void terminal.then(stop, stop);
  const iterator = source[Symbol.asyncIterator]();
  let exhausted = false;
  try {
    while (!stopped) {
      const next = await new Promise<IteratorResult<T>>((resolve, reject) => {
        wake = () => resolve({ done: true, value: undefined });
        // Both outcomes remain observed if native settlement wins the wait.
        Promise.resolve(iterator.next()).then(resolve, reject);
      });
      wake = null;
      if (stopped) return;
      if (next.done) {
        exhausted = true;
        return;
      }
      yield next.value;
    }
  } finally {
    wake = null;
    if (!exhausted && iterator.return) {
      try {
        // An async generator queues return behind its pending next(). Asking
        // it to close must not prevent playback settlement and owner cleanup
        // from waking that next() (EngineSubstrate does so with its sentinel).
        void Promise.resolve(iterator.return()).catch(() => undefined);
      } catch {
        // Best-effort cleanup cannot replace the native or source outcome.
      }
    }
  }
}
