/**
 * How far into each terminal's output this window has read, counted in bytes from the start of its
 * stream. A window that takes a terminal over needs it to know where its screen ends. Only a window
 * that saw a stream from its start, or joined it at a known point, can say; others are absent.
 */
const offsets = new Map<string, number>();

/** Starts counting a stream at `offset`, replacing any earlier count. */
export const startStreamCount = (wireId: string, offset: number): void => { offsets.set(wireId, offset); };

/** Counts bytes the view was given, if this stream is being counted. */
export function countStreamBytes(wireId: string, bytes: number): void {
  const read = offsets.get(wireId);
  if (read !== undefined) offsets.set(wireId, read + bytes);
}

export const stopStreamCount = (wireId: string): void => { offsets.delete(wireId); };

/** How far into a terminal's output this window has read, or undefined when it cannot say. */
export const terminalStreamOffset = (wireId: string): number | undefined => offsets.get(wireId);
