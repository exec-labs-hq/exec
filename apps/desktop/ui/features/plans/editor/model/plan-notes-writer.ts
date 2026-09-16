/** Final Plan editor notes-projection writer.
 * One writer, latest wins.
 *
 * The projection is rebuilt whenever the plan detail changes, which can be
 * faster than a write reaches disk. Two independent writes are two independent
 * races: if the second finishes first, the first lands afterwards and leaves a
 * stale `notes.md` behind - and because the caller had already recorded the
 * newer content as written, nothing would rewrite it until the next comment. A
 * harness would then read a conversation missing its last message.
 *
 * So writes are serialized here. While one is in flight the newest request is
 * remembered, and exactly that one is written next. Intermediate states are
 * skipped on purpose: the file is a projection, not a log, and only its final
 * state is meaningful.
 *
 * Requests are identified by a caller-supplied key rather than by content,
 * because two plans can project identical bytes - two plans with no comments,
 * most obviously - and one must never suppress the other's write.
 */

export interface ProjectionWriter {
  /**
   * Ask for `body` to become the file's content. Resolves when the writer has
   * settled, which may be after a newer request superseded this one.
   */
  write: (key: string, body: string) => Promise<void>;
  /** The key last written successfully, or null if nothing has been. */
  lastWritten: () => string | null;
}

export function createProjectionWriter(
  put: (body: string) => Promise<void>,
): ProjectionWriter {
  let written: string | null = null;
  let inFlight: Promise<void> | null = null;
  let pending: { key: string; body: string } | null = null;

  const drain = async (): Promise<void> => {
    while (pending !== null && pending.key !== written) {
      const request = pending;
      try {
        await put(request.body);
        written = request.key;
      } catch {
        // Nothing that failed may be recorded as written, so the next change
        // writes even if its content is unchanged.
        written = null;
        // A newer request that arrived while this one was failing is still the
        // truth, and it has never been attempted. Giving up here would leave
        // disk holding neither state until someone typed again, which is the
        // failure the person is least able to see.
        if (pending === request) {
          pending = null;
          return;
        }
        continue;
      }
      // Anything requested while that write was in flight is now the target.
      if (pending === request) pending = null;
    }
    pending = null;
  };

  return {
    write: (key, body) => {
      if (key === written && inFlight === null) return Promise.resolve();
      pending = { key, body };
      if (inFlight) return inFlight;
      inFlight = drain().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    lastWritten: () => written,
  };
}
