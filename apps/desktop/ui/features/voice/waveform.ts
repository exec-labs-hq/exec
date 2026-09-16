/**
 * waveform.ts — the shared 16-bar level meter (overlay pill + console session view).
 * Why: the waveform is the product's "I can hear you" heartbeat; one
 * implementation keeps the hard motion rule (transform: scaleY ONLY, report
 * §10, WKWebView-safe) enforced in a single place instead of copies drifting.
 * How it fits: audio:level events → setLevels(rms, peaks) → 30fps rAF loop →
 * scaleY() per bar. Never animates layout or paint properties.
 */

/** One mounted waveform: feed it levels, tint it, pause it, or tear it down. */
export interface Waveform {
  /** Store the latest mic energy; drawn on the next 30fps frame, never synchronously. */
  setLevels(rms: number, peaks: number[]): void;
  /** Tint bars via a token name (e.g. '--listen') — color semantics stay in CSS vars. */
  setColor(cssVarName: string): void;
  /** Stop the rAF loop, holding the current frame (thinking face, barge-in flush). */
  freeze(): void;
  /** Restart the rAF loop after freeze(). Safe to call when already running. */
  resume(): void;
  /** Cancel rAF and remove the bars; the handle is dead afterwards. */
  destroy(): void;
}

// --- tuning -------------------------------------------------------------------

/** Core batches audio:level at 30 Hz; drawing faster burns battery for nothing. */
const FRAME_MS = 1000 / 30;
/** Bars never hit zero — a dead-flat line reads as "mic broken", not "quiet". */
const FLOOR = 0.08;
/** Per-frame decay: bars rise instantly but fall smoothly, so speech looks alive. */
const FALL = 0.72;

/**
 * Mount a scaleY-only waveform into `container` (16 bars by default — the
 * Rust side emits UP TO 16 peak bands per tick; `setLevels` pads any missing
 * bands with `rms`). Bars are styled inline so the module works in any window
 * with no CSS dependency beyond the canonical styles/index.css.
 */
export function createWaveform(container: HTMLElement, barCount = 16): Waveform {
  container.style.display = 'flex';
  container.style.alignItems = 'center';
  container.style.gap = '3px';
  container.style.color = 'var(--listen)'; // ember default; callers re-tint

  const bars: HTMLElement[] = [];
  for (let i = 0; i < barCount; i += 1) {
    const bar = document.createElement('span');
    bar.style.cssText =
      'flex:none;width:3px;height:100%;border-radius:2px;' +
      `background:currentColor;transform:scaleY(${FLOOR});transform-origin:center;`;
    container.appendChild(bar);
    bars.push(bar);
  }

  const targets = new Array<number>(barCount).fill(0);
  const shown = new Array<number>(barCount).fill(0);
  let raf = 0;
  let lastDraw = 0;
  let running = false;

  const frame = (now: number): void => {
    raf = requestAnimationFrame(frame);
    if (now - lastDraw < FRAME_MS) return; // throttle rAF (usually 60/120Hz) down to 30fps
    lastDraw = now;
    for (let i = 0; i < barCount; i += 1) {
      const t = targets[i] ?? 0;
      const s = shown[i] ?? 0;
      const next = t > s ? t : s * FALL + t * (1 - FALL); // attack fast, decay smooth
      shown[i] = next;
      const bar = bars[i];
      if (bar) bar.style.transform = `scaleY(${Math.min(1, Math.max(FLOOR, next)).toFixed(3)})`;
    }
  };

  const start = (): void => {
    if (running) return;
    running = true;
    raf = requestAnimationFrame(frame);
  };
  const stop = (): void => {
    running = false;
    cancelAnimationFrame(raf);
  };
  start();

  return {
    setLevels(rms: number, peaks: number[]): void {
      // peaks is ≤16 bands (a tick that drained few samples ships fewer) —
      // pad the tail with rms so short arrays never freeze stale bars.
      for (let i = 0; i < barCount; i += 1) targets[i] = peaks[i] ?? rms;
    },
    setColor(cssVarName: string): void {
      container.style.color = `var(${cssVarName})`;
    },
    freeze: stop,
    resume: start,
    destroy(): void {
      stop();
      for (const bar of bars) bar.remove();
      bars.length = 0;
    },
  };
}
