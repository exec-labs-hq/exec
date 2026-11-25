/**
 * Canvas Video budget probe (rows P2, P3, P5, P10, P11 of 10-performance-tests-acceptance.md), beside
 * `canvas-performance-probe.ts`. It is pure: it counts, it never schedules. Handle spies are installed only
 * through `installVideoProbeForQa`, which is a no-op outside the QA build, so a normal window carries no
 * wrapper, no timer and no listener. Reports hold counts only, never media or URLs.
 */
export const MAX_VIDEO_PROBE_BYTES = 4 * 1024;
const MB = 1024 * 1024;

export interface VideoSurfaceSample {
  clipElements: number;
  videoElements: number;
  audioElements: number;
  liveMedia: number;
  domNodes: number;
  bitmapBytes: number;
}
export interface HandleTotals { raf: number; timers: number }

export const BUDGETS = {
  P2: { idle: { raf: 0, timers: 0 } },
  P3: { maxVideoElements: 3 },
  P5: { maxAudioElements: 1 },
  P10: { maxLiveMedia: 2 },
  P11: { maxClipElements: 60, maxBitmapBytes: 16 * MB },
} as const;
export type BudgetRow = keyof typeof BUDGETS;

export function sampleVideoSurface(doc: Document, extra: { bitmapBytes: number }): VideoSurfaceSample {
  const videoElements = doc.querySelectorAll('video').length;
  const audioElements = doc.querySelectorAll('audio').length;
  return {
    clipElements: doc.querySelectorAll('[data-clip-id]').length,
    videoElements,
    audioElements,
    liveMedia: videoElements + audioElements,
    domNodes: doc.querySelectorAll('*').length,
    bitmapBytes: extra.bitmapBytes,
  };
}

/** Returns one plain sentence per exceeded limit; an empty list means the row holds. */
export function checkBudget(row: BudgetRow, sample: VideoSurfaceSample, handles: HandleTotals | null): string[] {
  const out: string[] = [];
  if (row === 'P2' && handles) {
    if (handles.raf > BUDGETS.P2.idle.raf) out.push(`idle rAF handles ${handles.raf} > ${BUDGETS.P2.idle.raf}`);
    if (handles.timers > BUDGETS.P2.idle.timers) out.push(`idle timer handles ${handles.timers} > ${BUDGETS.P2.idle.timers}`);
  }
  if (row === 'P3' && sample.videoElements > BUDGETS.P3.maxVideoElements)
    out.push(`live video elements ${sample.videoElements} > ${BUDGETS.P3.maxVideoElements}`);
  if (row === 'P5' && sample.audioElements > BUDGETS.P5.maxAudioElements)
    out.push(`live audio elements ${sample.audioElements} > ${BUDGETS.P5.maxAudioElements}`);
  if (row === 'P10' && sample.liveMedia > BUDGETS.P10.maxLiveMedia)
    out.push(`live media elements ${sample.liveMedia} > ${BUDGETS.P10.maxLiveMedia}`);
  if (row === 'P11') {
    if (sample.clipElements > BUDGETS.P11.maxClipElements)
      out.push(`clip elements in the DOM ${sample.clipElements} > ${BUDGETS.P11.maxClipElements}`);
    if (sample.bitmapBytes > BUDGETS.P11.maxBitmapBytes)
      out.push(`ImageBitmap bytes ${sample.bitmapBytes} > ${BUDGETS.P11.maxBitmapBytes}`);
  }
  return out;
}

export function serializeVideoProbe(sample: VideoSurfaceSample, handles: HandleTotals | null): string {
  const json = JSON.stringify({ schema: 1, sample, handles });
  if (new TextEncoder().encode(json).length > MAX_VIDEO_PROBE_BYTES) throw new Error('Video probe report is too large.');
  return json;
}

type Win = Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame' | 'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval'>;

/**
 * Counts live handles by wrapping the scheduling functions. One-shot timers leave the live set when they fire.
 * `dispose` restores every original and is idempotent.
 */
export function installHandleSpies(win: Win) {
  const raf = new Set<number>();
  const timers = new Set<number>();
  const original = {
    requestAnimationFrame: win.requestAnimationFrame, cancelAnimationFrame: win.cancelAnimationFrame,
    setTimeout: win.setTimeout, clearTimeout: win.clearTimeout, setInterval: win.setInterval, clearInterval: win.clearInterval,
  };
  let disposed = false;
  win.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = original.requestAnimationFrame.call(win, (time) => { raf.delete(id); cb(time); });
    raf.add(id);
    return id;
  }) as Win['requestAnimationFrame'];
  win.cancelAnimationFrame = ((id: number) => { raf.delete(id); original.cancelAnimationFrame.call(win, id); }) as Win['cancelAnimationFrame'];
  win.setTimeout = ((cb: TimerHandler, ms?: number, ...args: unknown[]) => {
    const id = original.setTimeout.call(win, (...rest: unknown[]) => {
      timers.delete(id);
      if (typeof cb === 'function') (cb as (...a: unknown[]) => void)(...rest);
    }, ms, ...args) as unknown as number;
    timers.add(id);
    return id;
  }) as Win['setTimeout'];
  win.setInterval = ((cb: TimerHandler, ms?: number, ...args: unknown[]) => {
    const id = original.setInterval.call(win, cb, ms, ...args) as unknown as number;
    timers.add(id);
    return id;
  }) as Win['setInterval'];
  win.clearTimeout = ((id?: number) => { if (id !== undefined) timers.delete(id); original.clearTimeout.call(win, id); }) as Win['clearTimeout'];
  win.clearInterval = ((id?: number) => { if (id !== undefined) timers.delete(id); original.clearInterval.call(win, id); }) as Win['clearInterval'];
  return {
    live: (): HandleTotals => ({ raf: raf.size, timers: timers.size }),
    dispose() {
      if (disposed) return;
      disposed = true;
      Object.assign(win, original);
      raf.clear();
      timers.clear();
    },
  };
}

declare const __EXEC_CANVAS_PERFORMANCE_QA__: boolean;
const qaBuild = typeof __EXEC_CANVAS_PERFORMANCE_QA__ !== 'undefined' && __EXEC_CANVAS_PERFORMANCE_QA__;

/**
 * QA hook: exposes `window.__execVideoProbe.report(row)` for `scripts/agents/video-perf.mjs`. A no-op (and
 * nothing installed) outside the QA build. The returned function removes the hook and the spies.
 */
export function installVideoProbeForQa(
  win: Window & { __execVideoProbe?: unknown }, bitmapBytes: () => number, enabled?: boolean,
): () => void {
  if (!(enabled ?? qaBuild)) return () => {};
  const spies = installHandleSpies(win);
  const api = {
    report: (row: BudgetRow) => {
      const sample = sampleVideoSurface(win.document, { bitmapBytes: bitmapBytes() });
      return { json: serializeVideoProbe(sample, spies.live()), failures: checkBudget(row, sample, spies.live()) };
    },
  };
  win.__execVideoProbe = api;
  return () => {
    spies.dispose();
    if (win.__execVideoProbe === api) delete win.__execVideoProbe;
  };
}
