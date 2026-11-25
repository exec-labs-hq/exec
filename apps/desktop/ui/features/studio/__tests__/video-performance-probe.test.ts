import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUDGETS, checkBudget, installHandleSpies, installVideoProbeForQa, sampleVideoSurface, serializeVideoProbe, MAX_VIDEO_PROBE_BYTES,
} from '../runtime/video-performance-probe.js';

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

const mount = (html: string) => { document.body.innerHTML = html; };
const clips = (n: number) => Array.from({ length: n }, (_, i) => `<div data-clip-id="c${i}"></div>`).join('');

describe('video performance probe', () => {
  it('counts clip elements, live media elements and DOM nodes by class', () => {
    mount(`<div data-timeline-drop-zone="true">${clips(12)}</div><video></video><video></video><audio></audio>`);
    const sample = sampleVideoSurface(document, { bitmapBytes: 4096 });
    expect(sample).toMatchObject({ clipElements: 12, videoElements: 2, audioElements: 1, liveMedia: 3, bitmapBytes: 4096 });
    expect(sample.domNodes).toBeGreaterThan(12);
  });

  it('counts live rAF and timer handles through spies and restores everything on dispose', () => {
    const win = window;
    const rawRaf = win.requestAnimationFrame;
    const rawTimeout = win.setTimeout;
    const spies = installHandleSpies(win);
    const raf = win.requestAnimationFrame(() => {});
    const timer = win.setTimeout(() => {}, 60_000);
    const interval = win.setInterval(() => {}, 60_000);
    expect(spies.live()).toEqual({ raf: 1, timers: 2 });
    win.cancelAnimationFrame(raf);
    win.clearTimeout(timer);
    expect(spies.live()).toEqual({ raf: 0, timers: 1 });
    win.clearInterval(interval);
    expect(spies.live()).toEqual({ raf: 0, timers: 0 });
    spies.dispose();
    expect(win.requestAnimationFrame).toBe(rawRaf);
    expect(win.setTimeout).toBe(rawTimeout);
    spies.dispose(); // idempotent
  });

  it('a fired one-shot timer is no longer live', () => {
    vi.useFakeTimers();
    try {
      const spies = installHandleSpies(window);
      window.setTimeout(() => {}, 10);
      expect(spies.live().timers).toBe(1);
      vi.advanceTimersByTime(20);
      expect(spies.live().timers).toBe(0);
      spies.dispose();
    } finally { vi.useRealTimers(); }
  });

  it('enforces the P2, P3, P5, P10, P11 rows from 10-performance-tests-acceptance', () => {
    expect(BUDGETS.P2.idle).toEqual({ raf: 0, timers: 0 });
    expect(BUDGETS.P3.maxVideoElements).toBe(3);
    expect(BUDGETS.P5.maxAudioElements).toBe(1);
    expect(BUDGETS.P10.maxLiveMedia).toBe(2);
    expect(BUDGETS.P11.maxClipElements).toBe(60);
    expect(BUDGETS.P11.maxBitmapBytes).toBe(16 * 1024 * 1024);
    const ok = { clipElements: 12, videoElements: 1, audioElements: 1, liveMedia: 2, domNodes: 50, bitmapBytes: 1024 };
    expect(checkBudget('P2', ok, { raf: 0, timers: 0 })).toEqual([]);
    expect(checkBudget('P2', ok, { raf: 1, timers: 3 })).toEqual(['idle rAF handles 1 > 0', 'idle timer handles 3 > 0']);
    expect(checkBudget('P3', { ...ok, videoElements: 4 }, null)).toEqual(['live video elements 4 > 3']);
    expect(checkBudget('P5', { ...ok, audioElements: 2 }, null)).toEqual(['live audio elements 2 > 1']);
    expect(checkBudget('P10', { ...ok, liveMedia: 3 }, null)).toEqual(['live media elements 3 > 2']);
    expect(checkBudget('P11', { ...ok, clipElements: 61, bitmapBytes: 17 * 1024 * 1024 }, null))
      .toEqual(['clip elements in the DOM 61 > 60', 'ImageBitmap bytes 17825792 > 16777216']);
  });

  it('serializes bounded JSON that holds counts and handle totals only', () => {
    mount(clips(3));
    const json = serializeVideoProbe(sampleVideoSurface(document, { bitmapBytes: 0 }), { raf: 0, timers: 0 });
    expect(new TextEncoder().encode(json).length).toBeLessThan(MAX_VIDEO_PROBE_BYTES);
    expect(JSON.parse(json)).toMatchObject({ schema: 1, sample: { clipElements: 3 }, handles: { raf: 0, timers: 0 } });
    expect(json).not.toMatch(/\bhttps?:|blob:|exec-studio:/);
  });

  it('installVideoProbeForQa only deletes its own window probe instance on cleanup', () => {
    const win = window as Window & { __execVideoProbe?: { report: (row: 'P2') => { failures: string[] } } };
    const noop = installVideoProbeForQa(win, () => 0, false);
    expect(win.__execVideoProbe).toBeUndefined();
    noop();
    const stopFirst = installVideoProbeForQa(win, () => 128, true);
    const firstApi = win.__execVideoProbe;
    expect(firstApi?.report('P2').failures).toEqual([]);
    const stopSecond = installVideoProbeForQa(win, () => 256, true);
    const secondApi = win.__execVideoProbe;
    expect(secondApi).toBeDefined();
    expect(secondApi).not.toBe(firstApi);
    stopFirst();
    expect(win.__execVideoProbe).toBe(secondApi);
    stopSecond();
    expect(win.__execVideoProbe).toBeUndefined();
  });
});
