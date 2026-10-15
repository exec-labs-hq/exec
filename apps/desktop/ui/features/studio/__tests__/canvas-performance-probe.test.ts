import { describe, expect, test, vi } from 'vitest';
import { createCanvasPerformanceProbe, MAX_PRESENTATIONS, MAX_REPORT_BYTES } from '../runtime/canvas-performance-probe.js';
import type { PerformanceClock, PerformanceScene } from '../model/canvas-performance.js';

function fixture(images = false) {
  let now = 40;
  let next = 0;
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { at: number; callback: () => void }>();
  const clock: PerformanceClock = {
    now: () => now,
    frame(cb) { const id = ++next; frames.set(id, cb); return id; },
    cancelFrame: id => { frames.delete(id); },
    timer(cb, ms) { const id = ++next; timers.set(id, { at: now + ms, callback: cb }); return id; },
    cancelTimer: id => { timers.delete(id); },
  };
  let scene: PerformanceScene = {
    fixture: images ? 'images' : 'nodes', nodes: images ? 200 : 2000,
    imageNodes: images ? 200 : 0, distinctHashes: images ? 200 : 0,
    loadedHashes: images ? 200 : 0, decodedHashes: images ? 200 : 0,
    cssWidth: 1200, cssHeight: 800, backingWidth: 2400, backingHeight: 1600, dpr: 2,
    viewport: { panX: 7, panY: 9, zoom: 0.5 },
  };
  const move = vi.fn();
  const restore = vi.fn();
  const read = vi.fn(() => scene);
  let identity = { pageId: 'private-fixture-page', sceneVersion: 2 };
  const probe = createCanvasPerformanceProbe(10, true, clock);
  probe.attach({ scene: read, move, restore, identity: () => identity });
  const present = () => probe.presented({ renderVersion: 3, sceneVersion: identity.sceneVersion });
  function advance(ms: number, runFrames = true) {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now) {
      timers.delete(id); timer.callback();
    }
    if (runFrames) for (const [id, cb] of [...frames]) {
      frames.delete(id); cb();
    }
  }
  return { probe, present, advance, now: () => now, frames, timers, move, restore, read,
    setIdentity: (value: Partial<typeof identity>) => { identity = { ...identity, ...value }; },
    setScene: (value: Partial<PerformanceScene>) => { scene = { ...scene, ...value }; } };
}

function complete(fx: ReturnType<typeof fixture>, frames: number, duration = 5000) {
  fx.present();
  expect(fx.probe.start('pan')).toBe(true);
  const started = fx.now();
  for (let i = 0; i < frames; i++) { fx.advance(started + duration * (i + 1) / frames - fx.now(), false); fx.present(); }
  fx.advance(0);
  return fx.probe.getSnapshot().report.samples.at(-1)!;
}

describe('bounded exact-surface Canvas performance probe', () => {
  test('captures admission-to-first-flush once with explicit cache state', () => {
    const fx = fixture();
    fx.present();
    expect(fx.probe.getSnapshot().report.firstFlush).toMatchObject({
      startedMs: 10, presentedMs: 40, elapsedMs: 30, cachePrimedInWindow: true,
      renderVersion: 3, sceneVersion: 2,
    });
    fx.advance(300); fx.present();
    expect(fx.probe.getSnapshot().report.firstFlush?.presentedMs).toBe(40);
  });

  test('counts actual presentation callbacks and never stimulus frames', () => {
    const fx = fixture(); fx.present(); fx.probe.start('pan');
    for (let i = 0; i < 10; i++) fx.advance(16);
    expect(fx.move).toHaveBeenCalledTimes(11);
    expect(fx.probe.getSnapshot().state).toBe('sampling');
    fx.advance(4840);
    const sample = fx.probe.getSnapshot().report.samples[0]!;
    expect(sample).toMatchObject({ presentations: 0, stimulusFrames: 11, fps: 0, passes: false });
  });

  test('compares the exact fps without rounding a failing sample', () => {
    const fx = fixture();
    const report = complete(fx, 300, 5000.1);
    expect(report.fps).toBeLessThan(60);
    expect(report.fps.toFixed(0)).toBe('60');
    expect(report.passes).toBe(false);
    expect(report.timestampsMs).toHaveLength(300);
    expect(report.intervalsMs).toHaveLength(299);
    expect(report.p95IntervalMs).toBeGreaterThan(16);
  });

  test('retains a passing exact threshold and restores the original viewport', () => {
    const fx = fixture();
    const report = complete(fx, 300);
    expect(report.elapsedMs).toBeCloseTo(5000, 7);
    expect(report.fps).toBeCloseTo(60, 7);
    expect(fx.restore).toHaveBeenCalledExactlyOnceWith({ panX: 7, panY: 9, zoom: 0.5 });
    expect(fx.frames.size).toBe(0); expect(fx.timers.size).toBe(0);
  });

  test('opening-stage metadata leaves first flush, exact fps and motion cleanup unchanged', () => {
    const fx = fixture();
    const stages = { setupMs: 10, nativeOpenMs: 20, snapshotApplyMs: 30, replicaCreateMs: 40, finalizeMs: 50 };
    fx.probe.sessionStages(stages);
    const sample = complete(fx, 300, 5000.1);
    expect(sample.fps).toBe(300 * 1000 / sample.elapsedMs);
    expect(sample.fps).toBeLessThan(60);
    expect(sample.passes).toBe(false);
    expect(fx.probe.getSnapshot().report.firstFlush).toMatchObject({ startedMs: 10, presentedMs: 40, elapsedMs: 30 });
    expect(fx.probe.getSnapshot().report.sessionStages).toEqual(stages);
    expect(fx.frames.size).toBe(0);
    expect(fx.timers.size).toBe(0);
  });

  test('refuses unhydrated and undecoded image fixtures without stimulating them', () => {
    const fx = fixture(true); fx.present();
    fx.setScene({ loadedHashes: 199 });
    expect(fx.probe.start('zoom')).toBe(false);
    expect(fx.probe.getSnapshot().refusal).toBe('media');
    fx.setScene({ loadedHashes: 200, decodedHashes: 199 });
    expect(fx.probe.start('pan')).toBe(false);
    expect(fx.move).not.toHaveBeenCalled();
    expect(fx.frames.size).toBe(0); expect(fx.timers.size).toBe(0);
    fx.setScene({ decodedHashes: 200 });
    expect(fx.probe.start('zoom')).toBe(true);
    fx.probe.cancel();
  });

  test('one sample at a time, cancellation preserves evidence and releases all work', () => {
    const fx = fixture(); fx.present();
    expect(fx.probe.start('zoom')).toBe(true);
    expect(fx.probe.start('pan')).toBe(false);
    fx.advance(16); fx.present(); fx.probe.cancel();
    expect(fx.probe.getSnapshot().report.samples[0]).toMatchObject({ outcome: 'cancelled', presentations: 1 });
    expect(fx.frames.size).toBe(0); expect(fx.timers.size).toBe(0);
    expect(fx.restore).toHaveBeenCalledOnce();
    fx.probe.cancel(); expect(fx.restore).toHaveBeenCalledOnce();
  });

  test('retirement is permanent, forgets the target and ignores late presentations', () => {
    const fx = fixture(); fx.present(); fx.probe.start('pan');
    fx.probe.retire();
    const reads = fx.read.mock.calls.length;
    const report = fx.probe.serialize();
    fx.present(); fx.advance(20000); fx.probe.retire();
    expect(fx.read).toHaveBeenCalledTimes(reads);
    expect(fx.probe.serialize()).toBe(report);
    expect(fx.probe.start('zoom')).toBe(false);
    expect(fx.probe.getSnapshot().state).toBe('retired');
    expect(fx.frames.size).toBe(0); expect(fx.timers.size).toBe(0);
  });

  test('a stalled stimulus cannot run past the independent watchdog', () => {
    const fx = fixture(); fx.present(); fx.probe.start('pan');
    fx.advance(10000, false);
    expect(fx.probe.getSnapshot().report.samples[0]).toMatchObject({ outcome: 'watchdog', passes: false });
    expect(fx.frames.size).toBe(0); expect(fx.timers.size).toBe(0);
  });

  test('bounds raw presentation volume, completed sample retention and report bytes', () => {
    const fx = fixture(); fx.present(); fx.probe.start('pan');
    for (let i = 0; i <= MAX_PRESENTATIONS; i++) { fx.advance(1, false); fx.present(); }
    expect(fx.probe.getSnapshot().report.samples[0]).toMatchObject({ outcome: 'sample_limit', presentations: 900 });
    for (let i = 0; i < 3; i++) { fx.probe.start('zoom'); fx.probe.cancel(); }
    expect(fx.probe.start('pan')).toBe(false);
    expect(fx.probe.getSnapshot().refusal).toBe('capacity');
    const json = fx.probe.serialize();
    expect(new TextEncoder().encode(json).length).toBeLessThan(MAX_REPORT_BYTES);
    expect(json).not.toContain('person:'); expect(json).not.toContain('projectId');
    expect(JSON.parse(json).samples).toHaveLength(4);
  });

  test('explicit copy reads current width without mutating frozen first-flush metadata', () => {
    const fx = fixture(); fx.present();
    fx.setScene({ cssWidth: 440, backingWidth: 880 });
    const json = JSON.parse(fx.probe.serialize());
    expect(json.currentScene.cssWidth).toBe(440);
    expect(json.firstFlush.scene.cssWidth).toBe(1200);
    fx.probe.retire();
    expect(JSON.parse(fx.probe.serialize()).currentScene).toBeNull();
  });

  test('React subscribers receive summaries, never one update per measured frame', () => {
    const fx = fixture(); const notify = vi.fn(); const off = fx.probe.subscribe(notify);
    fx.present(); fx.probe.start('pan');
    expect(notify).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 60; i++) { fx.advance(16); fx.present(); }
    expect(notify).toHaveBeenCalledTimes(2);
    fx.probe.cancel(); expect(notify).toHaveBeenCalledTimes(3);
    off(); fx.probe.retire(); expect(notify).toHaveBeenCalledTimes(3);
  });
});


test.each(['same-count edit', 'same-count page switch'])('%s invalidates a sample before it can pass', change => {
  const fx = fixture(); fx.present(); fx.probe.start('pan');
  const started = fx.now();
  for (let i = 0; i < 300; i++) {
    fx.advance(started + 5000 * (i + 1) / 300 - fx.now(), false);
    if (i === 150) fx.setIdentity(change === 'same-count edit'
      ? { sceneVersion: 3 } : { pageId: 'another-private-page' });
    fx.present();
  }
  fx.advance(0);
  expect(fx.probe.getSnapshot().report.samples[0]).toMatchObject({ outcome: 'scene_changed', passes: false });
  expect(fx.frames.size).toBe(0); expect(fx.timers.size).toBe(0);
  expect(fx.probe.serialize()).not.toContain('private-page');
});
