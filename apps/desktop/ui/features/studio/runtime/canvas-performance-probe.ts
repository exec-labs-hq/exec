import type {
  PerformanceClock, PerformanceMode, PerformanceSample, PerformanceScene,
  PerformanceSnapshot, PerformanceTarget, PerformanceReport,
} from '../model/canvas-performance.js';
import { copySessionOpeningStages, type SessionOpeningStages } from '../model/session-opening.js';

export const SAMPLE_MS = 5_000;
export const WATCHDOG_MS = 10_000;
export const MAX_PRESENTATIONS = 900;
export const MAX_SAMPLES = 4;
export const MAX_REPORT_BYTES = 256 * 1024;

/** One exact surface, fixed actions and bounded reports; never allocates a render loop. */
export function createCanvasPerformanceProbe(startedMs: number, cachePrimedInWindow: boolean,
  clock: PerformanceClock, build: PerformanceReport['build'] = 'debug', seed?: PerformanceReport) {
  let target: PerformanceTarget | null = null;
  let retired = false;
  const sessionStages = copySessionOpeningStages(seed?.sessionStages);
  let snapshot: PerformanceSnapshot = {
    state: 'idle', refusal: null,
    report: { schema: 1, build, metric: 'canvaskit-flush-submission',
      openingPhases: { ...(seed?.openingPhases ?? { canvasKitReadyMs: null, sessionReadyMs: null }) },
      ...(sessionStages ? { sessionStages } : {}),
      firstFlush: seed?.firstFlush ?? null, currentScene: null, samples: [...(seed?.samples ?? [])] },
  };
  const listeners = new Set<() => void>();
  let active: {
    target: PerformanceTarget; mode: PerformanceMode; startedMs: number;
    initial: PerformanceScene; identity: ReturnType<PerformanceTarget['identity']>; timestamps: number[]; stimulusFrames: number;
    frame: number | null; watchdog: number | null;
  } | null = null;
  const publish = (next: PerformanceSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const unchanged = (sample: NonNullable<typeof active>) => {
    const identity = sample.target.identity();
    return identity.pageId === sample.identity.pageId && identity.sceneVersion === sample.identity.sceneVersion;
  };
  function finish(outcome: PerformanceSample['outcome']) {
    const sample = active;
    if (!sample) return;
    active = null;
    if (sample.frame !== null) clock.cancelFrame(sample.frame);
    if (sample.watchdog !== null) clock.cancelTimer(sample.watchdog);
    const endedMs = clock.now();
    const elapsedMs = endedMs - sample.startedMs;
    const intervals = sample.timestamps.slice(1).map((time, i) => time - sample.timestamps[i]!);
    const ordered = [...intervals].sort((a, b) => a - b);
    const fps = elapsedMs > 0 ? sample.timestamps.length * 1000 / elapsedMs : 0;
    const finalIdentity = sample.target.identity();
    if (!unchanged(sample)) outcome = 'scene_changed';
    const final = sample.target.scene();
    const stable = final.fixture === sample.initial.fixture && final.nodes === sample.initial.nodes
      && final.imageNodes === sample.initial.imageNodes && final.distinctHashes === sample.initial.distinctHashes
      && (final.fixture !== 'images' || (final.loadedHashes === 200 && final.decodedHashes === 200));
    // Cancels all scheduled work before restoring through normal viewport actions.
    if (finalIdentity.pageId === sample.identity.pageId) sample.target.restore(sample.initial.viewport);
    const report: PerformanceSample = {
      mode: sample.mode, outcome, startedMs: sample.startedMs, endedMs, elapsedMs,
      presentations: sample.timestamps.length, stimulusFrames: sample.stimulusFrames,
      fps, passes: outcome === 'complete' && stable && fps >= 60,
      timestampsMs: sample.timestamps, intervalsMs: intervals,
      p95IntervalMs: ordered.length ? ordered[Math.ceil(ordered.length * 0.95) - 1]! : null,
      initial: sample.initial, final,
    };
    publish({ state: outcome === 'retired' ? 'retired' : 'complete', refusal: null,
      report: { ...snapshot.report, samples: [...snapshot.report.samples, report] } });
  }
  function step() {
    const sample = active;
    if (!sample) return;
    sample.frame = null;
    if (!unchanged(sample)) { finish('scene_changed'); return; }
    const elapsed = clock.now() - sample.startedMs;
    if (elapsed >= WATCHDOG_MS) { finish('watchdog'); return; }
    if (elapsed >= SAMPLE_MS) { finish('complete'); return; }
    sample.stimulusFrames += 1;
    sample.target.move(sample.mode, elapsed, sample.initial.viewport);
    if (active === sample) sample.frame = clock.frame(step);
  }
  const refuse = (refusal: PerformanceSnapshot['refusal']) => {
    publish({ ...snapshot, state: 'refused', refusal });
    return false;
  };
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot: () => snapshot,
    attach(next: PerformanceTarget) { if (!retired) target = next; },
    sessionStages(value: SessionOpeningStages | null) {
      if (retired || snapshot.report.sessionStages) return;
      const stages = copySessionOpeningStages(value);
      if (stages) publish({ ...snapshot, report: { ...snapshot.report, sessionStages: stages } });
    },
    prepared(kind: 'canvasKit' | 'session') {
      if (retired) return;
      const field = kind === 'canvasKit' ? 'canvasKitReadyMs' : 'sessionReadyMs';
      const phases = snapshot.report.openingPhases;
      if (!phases || phases[field] !== null) return;
      const elapsed = clock.now() - startedMs;
      if (!Number.isFinite(elapsed) || elapsed < 0) return;
      publish({ ...snapshot, report: { ...snapshot.report, openingPhases: { ...phases, [field]: elapsed } } });
    },
    presented(versions: { renderVersion: number; sceneVersion: number }) {
      if (!target || retired) return;
      const time = clock.now();
      if (!snapshot.report.firstFlush) {
        publish({ ...snapshot, report: { ...snapshot.report, firstFlush: {
          startedMs, presentedMs: time, elapsedMs: time - startedMs, cachePrimedInWindow,
          ...versions, scene: target.scene(),
        } } });
      }
      if (!active) return;
      if (versions.sceneVersion !== active.identity.sceneVersion || !unchanged(active)) { finish('scene_changed'); return; }
      if (active.timestamps.length === MAX_PRESENTATIONS) { finish('sample_limit'); return; }
      active.timestamps.push(time);
    },
    start(mode: PerformanceMode) {
      if (active || retired) return false;
      if (!target) return refuse('surface');
      if (snapshot.report.samples.length === MAX_SAMPLES) return refuse('capacity');
      const initial = target.scene();
      if (initial.cssWidth <= 0 || initial.cssHeight <= 0 || initial.backingWidth <= 0 || initial.backingHeight <= 0)
        return refuse('surface');
      if (!initial.fixture || !snapshot.report.firstFlush) return refuse('fixture');
      if (initial.fixture === 'images' && (initial.loadedHashes !== 200 || initial.decodedHashes !== 200))
        return refuse('media');
      active = { target, mode, startedMs: clock.now(), initial, identity: target.identity(), timestamps: [], stimulusFrames: 0,
        frame: null, watchdog: null };
      active.watchdog = clock.timer(() => finish('watchdog'), WATCHDOG_MS);
      publish({ ...snapshot, state: 'sampling', refusal: null });
      step();
      return true;
    },
    cancel() { finish('cancelled'); },
    retire() {
      if (retired) return;
      retired = true;
      try { finish('retired'); }
      finally {
        target = null;
        if (snapshot.state !== 'retired') publish({ ...snapshot, state: 'retired' });
      }
    },
    serialize() {
      const json = JSON.stringify({ ...snapshot.report, currentScene: target?.scene() ?? null });
      if (new TextEncoder().encode(json).length > MAX_REPORT_BYTES) throw new Error('Canvas report is too large.');
      return json;
    },
  };
}
export type CanvasPerformanceProbe = ReturnType<typeof createCanvasPerformanceProbe>;
